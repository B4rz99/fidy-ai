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
import { ProviderAuthenticationFeature } from "@/features/provider-authentication/feature";
import { BrowserSessionBoundary } from "@/session/browser-session-boundary";
import { SessionContext } from "@/session/session-context";
import { makeWebAuthClient } from "@/transport/client";
import { beginInitialBrowserRequest } from "@/transport/initial-request";
import { beginInitialBrowserSession } from "@/transport/initial-session";

const apiOrigin = "https://api.test.fidyapp.com";

const recoveryCode = "ABCDE-FGHJK-LMNPQ-RSTUV-WXY23";

const waitingText = "Esperando confirmación";

const uncertainText = "No pudimos confirmar el acceso";

const seconds = 1_000;

type Answer = () => Promise<Response>;

type Network = (target: string | URL | Request, init?: RequestInit) => Promise<Response>;

const network = vi.fn<Network>();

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

const answers =
  (body: unknown, status = 200): Answer =>
  () =>
    Promise.resolve(reply(body, status));

const limited = answers({ error: { code: "rate_limited", retryAfterSeconds: 7 } }, 429);

const approved = answers({ status: "approved" });

const created = answers({ status: "created", backupRecoveryCode: recoveryCode });

const authenticated = answers({ status: "authenticated" });

const unreachable: Answer = () => Promise.reject(new TypeError("Failed to fetch"));

type Scenario = Readonly<{
  complete: ReadonlyArray<Answer>;
  redeem: ReadonlyArray<Answer>;
  sessionAfterRedeem: Option.Option<string>;
}>;

const scenario: Scenario = {
  complete: [approved],
  redeem: [authenticated],
  sessionAfterRedeem: Option.none(),
};

type AuthenticationServer = Readonly<{
  answer: Network;
  requestedAt: (path: string) => ReadonlyArray<number>;
}>;

const completePath = "/web/providers/google/complete";

const redeemPath = "/web/pairings/redeem";

const authenticationServer = (input: Scenario): AuthenticationServer => {
  const startedAt = DateTime.toEpochMillis(DateTime.nowUnsafe());
  const requests: Array<Readonly<{ path: string; second: number }>> = [];

  const requestedAt = (path: string): ReadonlyArray<number> =>
    requests.flatMap((request) => (request.path === path ? [request.second] : []));

  const scripted =
    (path: string, script: ReadonlyArray<Answer>): Answer =>
    () => {
      const next = script[requestedAt(path).length - 1];

      return next === undefined ? Promise.reject(new Error(`Unexpected ${path}`)) : next();
    };

  const readBinding: Answer = () => {
    const held = requestedAt(redeemPath).length === 0 ? Option.none() : input.sessionAfterRedeem;

    return Promise.resolve(reply({ binding: Option.getOrNull(held) }));
  };

  const routes = new Map<string, Answer>([
    ["/web/session/binding", readBinding],
    [
      "/web/providers/disclosure",
      answers({
        revision: "revision",
        text: "texto",
        policy: { publicUrl: "https://fidyapp.com/privacidad" },
      }),
    ],
    [
      "/web/pairings",
      answers({
        pairingId: "30000000-0000-4000-8000-000000000001",
        privateVerifier: "v".repeat(43),
        publicCode: "BCDF-GHJK",
        confirmationNumber: 47,
        expiresAt: DateTime.formatIso(DateTime.makeUnsafe(startedAt + 600 * seconds)),
        pollingIntervalSeconds: 5,
      }),
    ],
    ["/web/providers/google/start", answers({ authorizationUrl: "about:blank#authorize" })],
    ["/web/providers/google/status", answers({ status: "verified" })],
    [completePath, scripted(completePath, input.complete)],
    [redeemPath, scripted(redeemPath, input.redeem)],
  ]);

  const answer: Network = (target) => {
    const path = new URL(new Request(target).url).pathname;

    requests.push({
      path,
      second: (DateTime.toEpochMillis(DateTime.nowUnsafe()) - startedAt) / seconds,
    });

    const route = routes.get(path);

    return route === undefined ? Promise.reject(new Error(`Unexpected ${path}`)) : route();
  };

  return { answer, requestedAt };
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

const popupWindow = (): Window => {
  const frame = document.createElement("iframe");
  document.body.append(frame);

  if (frame.contentWindow === null) throw new Error("Missing popup window");

  return frame.contentWindow;
};

type Login = Readonly<{
  text: () => string;
  completed: () => number;
  requestedAt: AuthenticationServer["requestedAt"];
  press: (label: string) => Effect.Effect<void, Cause.UnknownError>;
}>;

const startedLogin = Effect.fn(function* (overrides: Partial<Scenario>) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const server = authenticationServer({ ...scenario, ...overrides });
  network.mockReset().mockImplementation(server.answer);
  vi.stubGlobal("fetch", network);
  vi.spyOn(window, "open").mockReturnValue(popupWindow());
  let completed = 0;

  const request = beginInitialBrowserRequest({ apiOrigin, context: false, transactions: false });
  const initial = beginInitialBrowserSession({ apiOrigin, context: false, request });

  const registry = yield* Effect.acquireRelease(
    Effect.sync(() => AtomRegistry.make()),
    (made) => Effect.sync(() => made.dispose())
  );

  const page = createRootRoute({
    component: () =>
      createElement(ProviderAuthenticationFeature, {
        children: ({ startLogin, render }) => [
          createElement("button", { key: "start", onClick: () => startLogin("google") }, "Entrar"),
          createElement("div", { key: "attempt" }, render(null)),
        ],
      }),
  });

  const container = document.createElement("div");
  document.body.append(container);

  const root = yield* Effect.acquireRelease(
    Effect.sync(() => createRoot(container)),
    (made) => reactWork(() => Promise.resolve(made.unmount())).pipe(Effect.orDie)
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

  const press = (label: string): Effect.Effect<void, Cause.UnknownError> =>
    reactWork(() => {
      const button = Array.from(container.querySelectorAll("button")).find(
        ({ textContent }) => textContent === label
      );

      if (button === undefined) throw new Error(`Missing ${label}`);

      return Promise.resolve(button.click());
    }).pipe(Effect.andThen(elapse(0)));

  yield* press("Entrar");

  return {
    text: (): string => container.textContent,
    completed: (): number => completed,
    requestedAt: server.requestedAt,
    press,
  } satisfies Login;
});

const journey = (body: Effect.Effect<void, Cause.UnknownError, Scope.Scope>): Promise<void> =>
  body.pipe(Effect.scoped, Effect.runPromise);

it("finishes the login once the limited completion and redemption are admitted", () =>
  journey(
    Effect.gen(function* () {
      const login = yield* startedLogin({
        complete: [limited, approved],
        redeem: [limited, authenticated],
      });

      yield* elapse(13);
      expect(login.completed()).toBe(0);
      expect(login.text()).toContain(waitingText);

      yield* elapse(1);
      expect(login.completed()).toBe(1);
      expect(login.requestedAt(completePath)).toEqual([0, 7]);
      expect(login.requestedAt(redeemPath)).toEqual([7, 14]);
    })
  ));

it("discloses the recovery code of an account created after a limited completion", () =>
  journey(
    Effect.gen(function* () {
      const login = yield* startedLogin({ complete: [limited, created] });

      yield* elapse(7);
      expect(login.text()).toContain(recoveryCode);
      expect(login.requestedAt(redeemPath)).toEqual([]);

      yield* login.press("Lo guardé");
      expect(login.completed()).toBe(1);
    })
  ));

it("signs in with the committed WebSession when the redemption response is lost", () =>
  journey(
    Effect.gen(function* () {
      const login = yield* startedLogin({
        redeem: [unreachable],
        sessionAfterRedeem: Option.some("20000000-0000-4000-8000-000000000001"),
      });

      yield* elapse(60);
      expect(login.completed()).toBe(1);
      expect(login.requestedAt(redeemPath)).toEqual([0]);
    })
  ));

it("never repeats a completion whose response was lost", () =>
  journey(
    Effect.gen(function* () {
      const login = yield* startedLogin({ complete: [unreachable] });

      yield* elapse(60);
      expect(login.text()).toContain(uncertainText);
      expect(login.requestedAt(completePath)).toEqual([0]);
      expect(login.completed()).toBe(0);
    })
  ));
