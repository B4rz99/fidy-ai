import { RegistryContext } from "@effect/atom-react";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { type Cause, DateTime, Deferred, Effect, Latch, Layer, Schema, type Scope } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { AtomRegistry } from "effect/reactivity";
import { type ReactElement, act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { initialApplicationValues } from "@/app/initial-values";
import { type ProviderPoll, makeProviderPoller, pairingProof } from "@/browser/provider-popup";
import { ProviderLinkPrompt } from "@/features/provider-link/feature";
import { providerReturnChannelName, providerReturnMessage } from "@/session/authentication-channel";
import { BrowserSessionBindingSchema, makeFidyClient, makeWebAuthClient } from "@/transport/client";
import { reactRendered } from "../../support/transitions";

const apiOrigin = "https://api.test.fidyapp.com";

const recoveryCode = "ABCDE-FGHJK-LMNPQ-RSTUV-WXY23";

const prompt = "Protege tu cuenta con Google o Microsoft";

type Standing = "established" | "missing";

type Reply = Readonly<{ status: number; body: unknown }>;

const profile = {
  data: {
    id: "10000000-0000-4000-8000-000000000001",
    serviceMarket: "CO",
    locale: "es-CO",
    timeZone: "America/Bogota",
    createdAt: "2026-01-01T00:00:00.000Z",
    trialPeriod: { startedAt: "2026-01-01T00:00:00.000Z", endsAt: "2026-01-08T00:00:00.000Z" },
  },
  next: [],
  categories: [],
};

const sessionEntry = (standing: Standing): typeof BrowserSessionBindingSchema.Type =>
  Schema.decodeUnknownSync(BrowserSessionBindingSchema)({
    binding: "20000000-0000-4000-8000-000000000001",
    initial: {
      status: "Granted",
      withdrawal: null,
      profile,
      providerCredential: standing,
      whatsapp: { status: "connected" },
    },
  });

const linked: Reply = {
  status: 200,
  body: { status: "linked", backupRecoveryCode: recoveryCode },
};

type Verification = "pending" | "verified";

type ProviderScript = Readonly<{
  link: Reply;
  verification: ReadonlyArray<Verification>;
  onPending: () => void;
  makePoll: () => ProviderPoll;
}>;

const verifiedLink: ProviderScript = {
  link: linked,
  verification: ["verified"],
  onPending: () => undefined,
  makePoll: makeProviderPoller,
};

const statusReplies = (
  verification: ReadonlyArray<Verification>,
  onPending: ProviderScript["onPending"]
): (() => Reply) => {
  const pending = [...verification];

  return () => {
    const status = pending.length > 1 ? pending.shift() : pending[0];

    if (status === "pending") onPending();

    return { status: 200, body: { status } };
  };
};

const checksAfterFirstAwait = (next: Latch.Latch) => (): ProviderPoll => {
  let checked = false;

  return (status, { pairing }) =>
    Effect.suspend(() => {
      const wait = checked ? next.await : Effect.void;
      checked = true;

      return Effect.andThen(wait, status({ payload: pairingProof(pairing) }));
    });
};

const providerReplies = (
  { link, verification, onPending }: ProviderScript,
  now: DateTime.Utc
): ReadonlyMap<string, () => Reply> =>
  new Map<string, () => Reply>([
    [
      "/web/pairings",
      (): Reply => ({
        status: 200,
        body: {
          pairingId: "30000000-0000-4000-8000-000000000001",
          privateVerifier: "v".repeat(43),
          publicCode: "BCDF-GHJK",
          confirmationNumber: 47,
          expiresAt: now.pipe(DateTime.add({ minutes: 10 }), DateTime.formatIso),
          pollingIntervalSeconds: 5,
        },
      }),
    ],
    [
      "/web/providers/google/start",
      (): Reply => ({ status: 200, body: { authorizationUrl: "about:blank#authorize" } }),
    ],
    ["/web/providers/google/status", statusReplies(verification, onPending)],
    ["/web/providers/google/link", (): Reply => link],
  ]);

const fakeTransport = (
  replies: ReadonlyMap<string, () => Reply>
): Layer.Layer<HttpClient.HttpClient> =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) => {
      const entry = replies.get(new URL(request.url).pathname);

      if (entry === undefined) return Effect.die(`Unexpected request ${request.url}`);
      const reply = entry();

      return Effect.succeed(
        HttpClientResponse.fromWeb(request, Response.json(reply.body, { status: reply.status }))
      );
    })
  );

const reactWork = (work: () => void): Effect.Effect<void, Cause.UnknownError> =>
  Effect.tryPromise(() => Promise.resolve(act(() => Promise.resolve(work()))));

const reactAssertion = (assertion: () => void): Effect.Effect<void, Cause.UnknownError> =>
  reactRendered(assertion);

const click = (container: HTMLElement, label: string): Effect.Effect<void, Cause.UnknownError> =>
  reactWork(() => {
    const button = Array.from(container.querySelectorAll("button")).find(
      (candidate) =>
        candidate.textContent === label || candidate.getAttribute("aria-label") === label
    );

    if (button === undefined) throw new Error(`Missing ${label}`);
    button.focus();
    button.click();
  });

const popupFrame = (): Window => {
  const frame = document.createElement("iframe");
  document.body.append(frame);

  if (frame.contentWindow === null) throw new Error("Missing popup window");

  return frame.contentWindow;
};

const severedPopup = (): Window => {
  const target = popupFrame();
  let navigated = false;

  const location = {
    replace: (): void => {
      navigated = true;
    },
  };

  return new Proxy(target, {
    get: (window, property): boolean | typeof location | (() => void) => {
      if (property === "closed") return navigated || window.closed;

      if (property === "location") return location;

      if (property === "close") return (): void => window.close();

      throw new Error("Unexpected window property " + String(property));
    },
  });
};

const announceReturn = (): void => {
  const channel = new BroadcastChannel(providerReturnChannelName);
  channel.postMessage(providerReturnMessage);
  channel.close();
};

const pageHeading = "Inicio";

const workspace = (): ReactElement =>
  createElement(
    "div",
    { className: "application-workspace" },
    createElement(ProviderLinkPrompt),
    createElement("main", null, createElement("h1", null, pageHeading))
  );

const focusedText = (): string =>
  document.activeElement === null || document.activeElement === document.body
    ? "nothing focused"
    : (document.activeElement.getAttribute("aria-label") ??
      `${document.activeElement.textContent}`);

const viewport = (desktop: boolean): void => {
  vi.stubGlobal("matchMedia", () => ({
    matches: desktop,
    addEventListener: (): void => undefined,
    removeEventListener: (): void => undefined,
  }));
};

beforeEach(() => viewport(false));

afterEach(() => {
  document.body.replaceChildren();
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "clipboard");
});

const renderPrompt = Effect.fn(function* (
  standing: Standing,
  script: ProviderScript = verifiedLink
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(window, "open").mockReturnValue(popupFrame());
  const now = yield* DateTime.now;
  const httpClient = fakeTransport(providerReplies(script, now));
  const apiClient = makeFidyClient({ apiOrigin, httpClient });
  const webAuthClient = makeWebAuthClient({ apiOrigin, httpClient });
  const entry = sessionEntry(standing);

  if (entry.binding === null) return yield* Effect.die("Missing binding");
  const binding = entry.binding;

  const registry = yield* Effect.acquireRelease(
    Effect.sync(() =>
      AtomRegistry.make({
        initialValues: initialApplicationValues({
          apiClient,
          webAuthClient,
          makePoll: script.makePoll,
          initial: {
            binding,
            initial: entry.initial,
            receivedAt: DateTime.toEpochMillis(now),
          },
        }),
      })
    ),
    (created) => Effect.sync(() => created.dispose())
  );

  const router = createRouter({
    routeTree: createRootRoute({ component: workspace }),
    context: { apiClient, webAuthClient },
    history: createMemoryHistory(),
  });

  const container = document.createElement("div");
  document.body.append(container);

  const root = yield* Effect.acquireRelease(
    Effect.sync(() => createRoot(container)),
    (created) => reactWork(() => created.unmount()).pipe(Effect.orDie)
  );

  yield* Effect.tryPromise(() => router.load());
  yield* reactWork(() =>
    root.render(
      createElement(
        RegistryContext.Provider,
        { value: registry },
        createElement(RouterProvider, { router })
      )
    )
  );

  return container;
});

const scenario = (body: Effect.Effect<void, Cause.UnknownError, Scope.Scope>): Promise<void> =>
  body.pipe(Effect.scoped, Effect.runPromise);

it("prompts a User without a ProviderCredential to link on first web access, and not one who has one", () =>
  scenario(
    Effect.gen(function* () {
      expect((yield* renderPrompt("missing")).textContent).toContain(prompt);
      expect((yield* renderPrompt("established")).textContent).not.toContain(prompt);
    })
  ));

it("offers linking as a named note instead of an assertive announcement", () =>
  scenario(
    Effect.gen(function* () {
      const container = yield* renderPrompt("missing");
      const offer = container.querySelector(`[role="note"][aria-labelledby]`);
      const label = offer?.getAttribute("aria-labelledby");

      expect(container.querySelector('[role="alert"]')).toBeNull();
      expect(document.getElementById(`${label}`)?.textContent).toBe(prompt);
    })
  ));

it("keeps the desktop layout in place and offers linking from a header control", () =>
  scenario(
    Effect.gen(function* () {
      viewport(true);
      const container = yield* renderPrompt("missing");

      expect(container.querySelector('[role="note"]')).toBeNull();
      yield* click(container, prompt);

      yield* reactAssertion(() => expect(document.body.textContent).toContain(prompt));
      expect(
        Array.from(document.querySelectorAll("button")).map((button) =>
          button.getAttribute("aria-label")
        )
      ).toEqual(expect.arrayContaining(["Vincular con Google", "Vincular con Microsoft"]));
    })
  ));

it("hides the prompt for the mounted page and moves focus to the page heading when the User chooses Ahora no", () =>
  scenario(
    Effect.gen(function* () {
      const container = yield* renderPrompt("missing");

      yield* click(container, "Ahora no");

      expect(container.textContent).not.toContain(prompt);
      expect(focusedText()).toBe(pageHeading);
    })
  ));

it("keeps the prompt hidden after Ahora no for the browser session, and offers it again in a new one", () =>
  scenario(
    Effect.gen(function* () {
      yield* click(yield* renderPrompt("missing"), "Ahora no");
      document.body.replaceChildren();

      expect((yield* renderPrompt("missing")).textContent).not.toContain(prompt);

      sessionStorage.clear();
      document.body.replaceChildren();

      expect((yield* renderPrompt("missing")).textContent).toContain(prompt);
    })
  ));

it("keeps the chosen provider focusable but unavailable while the User completes sign-in", () =>
  scenario(
    Effect.gen(function* () {
      const container = yield* renderPrompt("missing", {
        ...verifiedLink,
        verification: ["pending"],
      });

      yield* click(container, "Vincular con Google");
      yield* reactAssertion(() => expect(container.textContent).toContain("Esperando"));

      expect(focusedText()).toBe("Vincular con Google");
      expect(document.activeElement?.getAttribute("aria-disabled")).toBe("true");
    })
  ));

it("links once the provider verifies even when the popup looks closed after leaving Fidy", () =>
  scenario(
    Effect.gen(function* () {
      const pendingAnswered = yield* Deferred.make<void>();
      const nextCheck = yield* Latch.make();

      const container = yield* renderPrompt("missing", {
        ...verifiedLink,
        verification: ["pending", "verified"],
        onPending: () => Deferred.doneUnsafe(pendingAnswered, Effect.void),
        makePoll: checksAfterFirstAwait(nextCheck),
      });

      vi.spyOn(window, "open").mockReturnValue(severedPopup());

      yield* click(container, "Vincular con Google");
      yield* Deferred.await(pendingAnswered);
      expect(container.textContent).not.toContain(recoveryCode);
      announceReturn();
      yield* nextCheck.open;
      yield* reactAssertion(() => expect(container.textContent).toContain(recoveryCode));
      expect(container.textContent).not.toContain("Cancelaste la vinculación");
    })
  ));

it("reports the User's cancellation after Cancelar", () =>
  scenario(
    Effect.gen(function* () {
      const container = yield* renderPrompt("missing", {
        ...verifiedLink,
        verification: ["pending"],
      });

      yield* click(container, "Vincular con Google");
      yield* reactAssertion(() => expect(container.textContent).toContain("Cancelar"));
      yield* click(container, "Cancelar");

      yield* reactAssertion(() =>
        expect(container.textContent).toContain("Cancelaste la vinculación")
      );
      expect(container.textContent).toContain("código de recuperación nuevo en Cuenta");
      expect(focusedText()).toContain("Ahora no");
    })
  ));

it("focuses the BackupRecoveryCode shown once after linking, then the page heading once it is saved", () =>
  scenario(
    Effect.gen(function* () {
      const container = yield* renderPrompt("missing");

      yield* click(container, "Vincular con Google");
      yield* reactAssertion(() => expect(container.textContent).toContain(recoveryCode));
      expect(focusedText()).toContain(recoveryCode);
      yield* click(container, "Ya lo guardé");

      expect(container.textContent).not.toContain(recoveryCode);
      expect(container.textContent).not.toContain(prompt);
      expect(focusedText()).toBe(pageHeading);
    })
  ));

it("copies the BackupRecoveryCode shown once after linking", () =>
  scenario(
    Effect.gen(function* () {
      const clipboard = { text: "" };

      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          readText: () => Promise.resolve(clipboard.text),
          writeText: (value: string) => {
            clipboard.text = value;

            return Promise.resolve();
          },
        },
      });
      const container = yield* renderPrompt("missing");

      yield* click(container, "Vincular con Google");
      yield* reactAssertion(() => expect(container.textContent).toContain(recoveryCode));
      yield* click(container, "Copiar código");
      yield* reactAssertion(() => expect(container.textContent).toContain("Copiado"));

      expect(clipboard.text).toBe(recoveryCode);
    })
  ));

it.each([
  [409, "owned", "Esa cuenta ya pertenece a otro usuario de Fidy."],
  [403, "stale", "Por seguridad, inicia sesión de nuevo antes de vincular tu cuenta."],
])(
  "announces a %s %s link refusal and keeps focus on the chosen provider, without disclosing a code",
  (status, refusal, message) =>
    scenario(
      Effect.gen(function* () {
        const container = yield* renderPrompt("missing", {
          ...verifiedLink,
          link: { status, body: { status: refusal } },
        });

        yield* click(container, "Vincular con Google");
        yield* reactAssertion(() =>
          expect(container.querySelector('[role="alert"]')?.textContent).toContain(message)
        );

        expect(focusedText()).toBe("Vincular con Google");
        expect(container.textContent).not.toContain(recoveryCode);
      })
    )
);

it("focuses an already linked explanation, then the page heading once the User acknowledges it", () =>
  scenario(
    Effect.gen(function* () {
      const container = yield* renderPrompt("missing", {
        ...verifiedLink,
        link: { status: 409, body: { status: "linked" } },
      });

      yield* click(container, "Vincular con Google");
      yield* reactAssertion(() =>
        expect(focusedText()).toContain("Tu cuenta de Fidy ya tiene Google o Microsoft vinculado.")
      );
      yield* click(container, "Entendido");

      expect(container.textContent).not.toContain(prompt);
      expect(focusedText()).toBe(pageHeading);
    })
  ));
