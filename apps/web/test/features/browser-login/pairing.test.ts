import { RegistryContext } from "@effect/atom-react";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { type Cause, DateTime, Effect, Option, type Scope } from "effect";
import { AtomRegistry } from "effect/reactivity";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { BrowserLoginPairingFeature } from "@/features/browser-login/feature";
import { BrowserSessionBoundary } from "@/session/browser-session-boundary";
import { SessionContext } from "@/session/session-context";
import { makeWebAuthClient } from "@/transport/client";
import { beginInitialBrowserRequest } from "@/transport/initial-request";
import { beginInitialBrowserSession } from "@/transport/initial-session";

const apiOrigin = "https://api.test.fidyapp.com";

const publicCode = "BCDF-GHJK";

const earlierSession = "20000000-0000-4000-8000-000000000009";

const awaitingText = "Esperando tu confirmación";

const uncertainText = "No pudimos confirmar el acceso";

const invalidText = "Acceso no autorizado";

const expiredText = "El código venció";

const emailCode = "BCDF-GHJK-LMNP-QRST-VWXZ-2345";

const seconds = 1_000;

type Delivery =
  | "answered"
  | "unreachable"
  | "silent"
  | "unavailable"
  | "cut-off"
  | "unreadable"
  | "slowed"
  | "answered-late"
  | "response-lost"
  | "response-and-cookie-lost";

type Scenario = Readonly<{
  deliveries: ReadonlyArray<Delivery>;
  approvedFromPoll: number;
  lifetimeSeconds: number;
  heldSession: Option.Option<string>;
  bindingOutages: number;
  acceptanceAnswer: "answered" | "lost";
}>;

const scenario: Scenario = {
  deliveries: [],
  approvedFromPoll: Number.POSITIVE_INFINITY,
  lifetimeSeconds: 600,
  heldSession: Option.none(),
  bindingOutages: 0,
  acceptanceAnswer: "answered",
};

type Network = (target: string | URL | Request, init?: RequestInit) => Promise<Response>;

const network = vi.fn<Network>();

type PairingServer = Readonly<{
  answer: Network;
  pollSeconds: () => ReadonlyArray<number>;
  issued: ReadonlyArray<string>;
}>;

const unreachable = (): Promise<Response> => Promise.reject(new TypeError("Failed to fetch"));

const silent = (): Promise<Response> => Effect.runPromise(Effect.never);

const epochMillis = (): number => DateTime.toEpochMillis(DateTime.nowUnsafe());

const pageBytes = (text: string): Uint8Array => Uint8Array.from(new TextEncoder().encode(text));

const reply = (body: unknown, status = 200): Response =>
  new Response(
    new ReadableStream({
      start: (controller): void => {
        controller.enqueue(pageBytes(JSON.stringify(body)));
        controller.close();
      },
    }),
    { status, headers: { "content-type": "application/json" } }
  );

const cutOff = (): Response =>
  new Response(
    new ReadableStream({
      start: (controller): void => {
        controller.enqueue(pageBytes('{"status":'));
      },
      pull: (controller): void => {
        controller.error(new TypeError("network connection was lost"));
      },
    }),
    { status: 202, headers: { "content-type": "application/json" } }
  );

const invalidPairing = (): Response =>
  reply(
    {
      error: {
        code: "pairing_invalid",
        message: "Esta vinculación ya no es válida. Inicia de nuevo.",
      },
    },
    400
  );

const pairingServer = (input: Scenario): PairingServer => {
  const startedAt = epochMillis();

  const expiresAt = DateTime.formatIso(
    DateTime.makeUnsafe(startedAt + input.lifetimeSeconds * seconds)
  );

  const polledAt: Array<number> = [];
  const issued: Array<string> = [];
  let cookie = input.heldSession;
  let bindingReads = 0;
  let codeAccepted = false;

  const redeem = (keepCookie: boolean): Response => {
    if (!codeAccepted && polledAt.length < input.approvedFromPoll) {
      return reply({ status: "pending_approval", expiresAt, pollingIntervalSeconds: 5 }, 202);
    }

    if (issued.length > 0) return invalidPairing();
    const session = "20000000-0000-4000-8000-000000000001";
    issued.push(session);

    if (keepCookie) cookie = Option.some(session);

    return reply({ status: "authenticated" });
  };

  const deliver: Readonly<Record<Delivery, () => Promise<Response>>> = {
    answered: () => Promise.resolve(redeem(true)),
    unreachable,
    silent,
    unavailable: () => Promise.resolve(reply({ status: "unavailable" }, 503)),
    "cut-off": () => Promise.resolve(cutOff()),
    unreadable: () => Promise.resolve(reply({ status: "unknown" })),
    slowed: () =>
      Promise.resolve(reply({ error: { code: "rate_limited", retryAfterSeconds: 10 } }, 429)),
    "answered-late": () =>
      Effect.succeed(redeem(true)).pipe(Effect.delay("2 seconds"), Effect.runPromise),
    "response-lost": () => {
      redeem(true);

      return unreachable();
    },
    "response-and-cookie-lost": () => {
      redeem(false);

      return unreachable();
    },
  };

  const readBinding = (): Promise<Response> => {
    bindingReads += 1;

    return bindingReads > 1 && bindingReads <= 1 + input.bindingOutages
      ? unreachable()
      : Promise.resolve(reply({ binding: Option.getOrNull(cookie) }));
  };

  const acceptCode = (): Promise<Response> => {
    codeAccepted = true;

    return input.acceptanceAnswer === "lost"
      ? unreachable()
      : Promise.resolve(reply({ status: "pairing_approved" }));
  };

  const answer: Network = (target) => {
    const url = new URL(new Request(target).url);

    switch (url.pathname) {
      case "/web/session/binding":
        return readBinding();
      case "/web/pairings":
        return Promise.resolve(
          reply({
            pairingId: "30000000-0000-4000-8000-000000000001",
            privateVerifier: "v".repeat(43),
            publicCode,
            confirmationNumber: 47,
            expiresAt,
            pollingIntervalSeconds: 5,
          })
        );
      case "/web/email/authentication/start":
        return Promise.resolve(reply({ status: "pending", retryAfterSeconds: 60 }, 202));
      case "/web/email/authentication/complete":
        return acceptCode();
      case "/web/pairings/redeem":
        polledAt.push((epochMillis() - startedAt) / seconds);

        return deliver[input.deliveries[polledAt.length - 1] ?? "answered"]();
      default:
        return Promise.reject(new Error(`Unexpected request ${url.pathname}`));
    }
  };

  return {
    answer,
    pollSeconds: () => polledAt,
    issued,
  };
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const reactWork = <A>(work: () => Promise<A>): Effect.Effect<void, Cause.UnknownError> =>
  Effect.tryPromise(() => Promise.resolve(act(() => work().then(() => undefined))));

const elapse = (elapsedSeconds: number): Effect.Effect<void, Cause.UnknownError> =>
  reactWork(() => vi.advanceTimersByTimeAsync(elapsedSeconds * seconds));

type Login = Readonly<{
  text: () => string;
  announced: () => ReadonlyArray<string>;
  completed: () => number;
  pollSeconds: () => ReadonlyArray<number>;
  issued: ReadonlyArray<string>;
}>;

const loginPage = Effect.fn(function* (method: "email" | "whatsapp", overrides: Partial<Scenario>) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const server = pairingServer({ ...scenario, ...overrides });
  network.mockReset().mockImplementation(server.answer);
  vi.stubGlobal("fetch", network);
  let completed = 0;

  const request = beginInitialBrowserRequest({ apiOrigin, context: false, transactions: false });
  const initial = beginInitialBrowserSession({ apiOrigin, context: false, request });

  const registry = yield* Effect.acquireRelease(
    Effect.sync(() => AtomRegistry.make()),
    (created) => Effect.sync(() => created.dispose())
  );

  const page = createRootRoute({
    component: () =>
      createElement(BrowserLoginPairingFeature, {
        children: ({ start, render }) => [
          createElement("button", { key: "start", onClick: start }, "Iniciar"),
          createElement(
            "div",
            { key: "pairing" },
            render(method, () => undefined)
          ),
        ],
      }),
  });

  const container = document.createElement("div");
  document.body.append(container);

  const root = yield* Effect.acquireRelease(
    Effect.sync(() => createRoot(container)),
    (created) => reactWork(() => Promise.resolve(created.unmount())).pipe(Effect.orDie)
  );

  yield* reactWork(() =>
    Promise.resolve(
      root.render(
        createElement(
          SessionContext.Provider,
          {
            value: Option.some({
              authentication: "signed-out" as const,
              completeLogin: (): void => {
                completed += 1;
              },
              completeLogout: (): void => undefined,
              expireAuthentication: (): void => undefined,
              replaceAuthenticationLifetime: (): void => undefined,
            }),
          },
          createElement(BrowserSessionBoundary, {
            apiOrigin,
            initial,
            pending: null,
            children: (session) =>
              createElement(
                RegistryContext.Provider,
                { value: registry },
                createElement(RouterProvider, {
                  router: createRouter({
                    routeTree: page,
                    context: {
                      webAuthClient: makeWebAuthClient({ apiOrigin, session }),
                      sessionBinding: session.binding,
                    },
                    history: createMemoryHistory(),
                  }),
                })
              ),
          })
        )
      )
    )
  );
  yield* elapse(0);

  return {
    text: (): string => container.textContent,
    announced: (): ReadonlyArray<string> =>
      Array.from(container.querySelectorAll("[aria-live]"), ({ textContent }) => textContent),
    completed: (): number => completed,
    pollSeconds: server.pollSeconds,
    issued: server.issued,
  } satisfies Login;
});

const startedLogin = Effect.fn(function* (overrides: Partial<Scenario>) {
  const login = yield* loginPage("whatsapp", overrides);
  yield* reactWork(() => Promise.resolve(document.querySelector("button")?.click()));
  yield* elapse(0);
  expect(login.text()).toContain(publicCode);

  return login;
});

const emailLogin = Effect.fn(function* (overrides: Partial<Scenario>) {
  const login = yield* loginPage("email", overrides);

  const submit = Effect.fn(function* (field: string, value: string) {
    yield* reactWork(() => {
      document.querySelector(`input[name=${field}]`)?.setAttribute("value", value);
      document.querySelector("form")?.requestSubmit();

      return Promise.resolve();
    });
    yield* elapse(0);
  });

  yield* submit("email", "person@example.test");

  return { ...login, submitCode: submit("combinedCode", emailCode) };
});

const journey = (body: Effect.Effect<void, Cause.UnknownError, Scope.Scope>): Promise<void> =>
  body.pipe(Effect.scoped, Effect.runPromise);

it("announces the number to tap in WhatsApp and never shows more time than a code lasts", () =>
  journey(
    Effect.gen(function* () {
      const serverAheadSeconds = 1.4;
      const login = yield* startedLogin({ lifetimeSeconds: 600 + serverAheadSeconds });

      expect(login.announced()).toContain("Toca este número en WhatsApp 47");
      expect(login.text()).toContain("Válido durante 10:00");
    })
  ));

it.each([
  { failure: "unreachable", nextPoll: 10 },
  { failure: "unavailable", nextPoll: 10 },
  { failure: "cut-off", nextPoll: 10 },
  { failure: "silent", nextPoll: 20 },
] as const)(
  "signs in after approval although a pending poll was $failure",
  ({ failure, nextPoll }) =>
    journey(
      Effect.gen(function* () {
        const login = yield* startedLogin({ deliveries: [failure], approvedFromPoll: 2 });

        yield* elapse(nextPoll - 1);
        expect(login.text()).toContain(awaitingText);
        expect(login.text()).toContain(publicCode);
        expect(login.completed()).toBe(0);

        yield* elapse(1);
        expect(login.completed()).toBe(1);
        expect(login.pollSeconds()).toEqual([5, nextPoll]);
        expect(login.issued).toHaveLength(1);
      })
    )
);

it("signs in with the committed WebSession when only the redemption response is lost", () =>
  journey(
    Effect.gen(function* () {
      const login = yield* startedLogin({ deliveries: ["response-lost"], approvedFromPoll: 1 });

      yield* elapse(5);
      expect(login.completed()).toBe(1);

      yield* elapse(60);
      expect(login.pollSeconds()).toEqual([5]);
      expect(login.completed()).toBe(1);
      expect(login.issued).toHaveLength(1);
    })
  ));

it("checks for the WebSession again when the refusal follows a lost response", () =>
  journey(
    Effect.gen(function* () {
      const login = yield* startedLogin({
        deliveries: ["response-lost"],
        approvedFromPoll: 1,
        bindingOutages: 2,
      });

      yield* elapse(9);
      expect(login.completed()).toBe(0);
      expect(login.text()).toContain(awaitingText);

      yield* elapse(1);
      expect(login.completed()).toBe(1);
      expect(login.issued).toHaveLength(1);
    })
  ));

it("reports uncertainty when the refusal follows a lost response and no WebSession arrived", () =>
  journey(
    Effect.gen(function* () {
      const login = yield* startedLogin({
        deliveries: ["response-and-cookie-lost"],
        approvedFromPoll: 1,
      });

      yield* elapse(10);
      expect(login.text()).toContain(uncertainText);
      expect(login.text()).not.toContain(invalidText);
      expect(login.completed()).toBe(0);
      expect(login.issued).toHaveLength(1);
    })
  ));

it("reports an invalid pairing when no earlier response was lost", () =>
  journey(
    Effect.gen(function* () {
      const login = yield* startedLogin({});
      network.mockImplementation(() => Promise.resolve(invalidPairing()));

      yield* elapse(5);
      expect(login.text()).toContain(invalidText);
      expect(login.completed()).toBe(0);
    })
  ));

it("does not mistake the WebSession held before a new login for its result", () =>
  journey(
    Effect.gen(function* () {
      const login = yield* startedLogin({
        deliveries: ["unreachable"],
        approvedFromPoll: 2,
        heldSession: Option.some(earlierSession),
      });

      yield* elapse(9);
      expect(login.completed()).toBe(0);
      expect(login.text()).toContain(awaitingText);

      yield* elapse(1);
      expect(login.completed()).toBe(1);
      expect(login.issued).toHaveLength(1);
    })
  ));

it("keeps the cadence the server slowed after a poll fails", () =>
  journey(
    Effect.gen(function* () {
      const login = yield* startedLogin({ deliveries: ["slowed", "unreachable"] });

      yield* elapse(35);
      expect(login.pollSeconds()).toEqual([5, 15, 25, 35]);
      expect(login.text()).toContain(awaitingText);
    })
  ));

it("stops at once on an answer it cannot read", () =>
  journey(
    Effect.gen(function* () {
      const login = yield* startedLogin({ deliveries: ["unreadable"] });

      yield* elapse(60);
      expect(login.text()).toContain(uncertainText);
      expect(login.pollSeconds()).toEqual([5]);
    })
  ));

it("expires on time when every poll fails and the last one is still unanswered", () =>
  journey(
    Effect.gen(function* () {
      const login = yield* startedLogin({
        deliveries: ["unreachable", "unavailable", "unreachable", "silent"],
        lifetimeSeconds: 22,
      });

      yield* elapse(21);
      expect(login.text()).toContain(awaitingText);

      yield* elapse(1);
      expect(login.text()).toContain(expiredText);
      expect(login.pollSeconds()).toEqual([5, 10, 15, 20]);

      yield* elapse(60);
      expect(login.pollSeconds()).toEqual([5, 10, 15, 20]);
      expect(login.completed()).toBe(0);
    })
  ));

it.each([
  { moment: "before the first poll", submittedAt: 2, polls: [2] },
  { moment: "between two polls", submittedAt: 6, polls: [5, 6] },
])("signs in as soon as the server accepts an emailed code $moment", ({ submittedAt, polls }) =>
  journey(
    Effect.gen(function* () {
      const login = yield* emailLogin({});

      yield* elapse(submittedAt);
      expect(login.completed()).toBe(0);

      yield* login.submitCode;
      expect(login.completed()).toBe(1);

      yield* elapse(60);
      expect(login.pollSeconds()).toEqual(polls);
      expect(login.completed()).toBe(1);
      expect(login.issued).toHaveLength(1);
    })
  )
);

it("redeems once the pending answer in flight arrives when a code is accepted meanwhile", () =>
  journey(
    Effect.gen(function* () {
      const login = yield* emailLogin({ deliveries: ["answered-late"] });

      yield* elapse(6);
      yield* login.submitCode;
      expect(login.completed()).toBe(0);

      yield* elapse(1);
      expect(login.completed()).toBe(1);
      expect(login.pollSeconds()).toEqual([5, 7]);
      expect(login.issued).toHaveLength(1);
    })
  ));

it("waits out a limit the server stated before redeeming an accepted code", () =>
  journey(
    Effect.gen(function* () {
      const login = yield* emailLogin({ deliveries: ["slowed"] });

      yield* elapse(6);
      yield* login.submitCode;
      yield* elapse(8);
      expect(login.completed()).toBe(0);

      yield* elapse(1);
      expect(login.completed()).toBe(1);
      expect(login.pollSeconds()).toEqual([5, 15]);
    })
  ));

it("signs in at the next poll when the answer that accepted an emailed code is lost", () =>
  journey(
    Effect.gen(function* () {
      const login = yield* emailLogin({ acceptanceAnswer: "lost" });

      yield* elapse(6);
      yield* login.submitCode;
      yield* elapse(3);
      expect(login.completed()).toBe(0);

      yield* elapse(1);
      expect(login.completed()).toBe(1);
      expect(login.pollSeconds()).toEqual([5, 10]);
      expect(login.issued).toHaveLength(1);
    })
  ));
