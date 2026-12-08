import { RegistryContext } from "@effect/atom-react";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { type Cause, DateTime, Effect, Layer, Option, Predicate, type Scope } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { AtomRegistry } from "effect/reactivity";
import { type ReactElement, act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LoginPage } from "@/app/login-page";
import { SessionContext, type SessionContextValue } from "@/session/session-context";
import { makeFidyClient, makeWebAuthClient } from "@/transport/client";

const apiOrigin = "https://api.test.fidyapp.com";

const recoveryCode = "ABCDE-FGHJK-LMNPQ-RSTUV-WXY23";

const disclosureRevision = "web-2026-01-01";

type Reply = Readonly<{ status: number; body: unknown }>;

type Verification = "pending" | "verified" | "rejected";

const statusReplies = (verification: ReadonlyArray<Verification>): (() => Reply) => {
  const pending = [...verification];

  return () => ({
    status: 200,
    body: { status: pending.length > 1 ? pending.shift() : pending[0] },
  });
};

const providerReplies = (
  input: Readonly<{
    complete: Reply;
    redeem: Reply;
    verification: ReadonlyArray<Verification>;
    now: DateTime.Utc;
  }>
): ReadonlyMap<string, () => Reply> =>
  new Map<string, () => Reply>([
    [
      "/web/providers/disclosure",
      () => ({
        status: 200,
        body: {
          revision: disclosureRevision,
          text: "Tratamiento de datos",
          policy: { publicUrl: "https://fidyapp.com/privacidad" },
        },
      }),
    ],
    [
      "/web/pairings",
      () => ({
        status: 200,
        body: {
          pairingId: "30000000-0000-4000-8000-000000000001",
          privateVerifier: "v".repeat(43),
          publicCode: "BCDF-GHJK",
          expiresAt: DateTime.formatIso(DateTime.add(input.now, { minutes: 10 })),
          pollingIntervalSeconds: 5,
        },
      }),
    ],
    [
      "/web/providers/google/start",
      () => ({ status: 200, body: { authorizationUrl: "about:blank#authorize" } }),
    ],
    ["/web/providers/google/status", statusReplies(input.verification)],
    ["/web/providers/google/complete", () => input.complete],
    [
      "/web/providers/microsoft/start",
      () => ({ status: 200, body: { authorizationUrl: "about:blank#authorize" } }),
    ],
    ["/web/providers/microsoft/status", statusReplies(input.verification)],
    ["/web/providers/microsoft/complete", () => input.complete],
    ["/web/pairings/redeem", () => input.redeem],
  ]);

const approved: Reply = { status: 200, body: { status: "approved" } };

const redeemedReply: Reply = { status: 200, body: { status: "authenticated" } };

const created: Reply = {
  status: 200,
  body: { status: "created", backupRecoveryCode: recoveryCode },
};

const fakeTransport = (
  replies: ReadonlyMap<string, () => Reply>,
  payloads: Array<Readonly<{ path: string; payload: unknown }>>
): Layer.Layer<HttpClient.HttpClient> =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) => {
      const path = new URL(request.url).pathname;
      const entry = replies.get(path);

      if (entry === undefined) return Effect.die(`Unexpected request ${request.url}`);

      if (
        Predicate.isTagged("Uint8Array")(request.body) &&
        request.body.contentType === "application/json"
      ) {
        payloads.push({ path, payload: JSON.parse(request.body.text ?? "") });
      }

      const reply = entry();

      return Effect.succeed(
        HttpClientResponse.fromWeb(request, Response.json(reply.body, { status: reply.status }))
      );
    })
  );

const reactWork = (work: () => void): Effect.Effect<void, Cause.UnknownError> =>
  Effect.tryPromise(() => Promise.resolve(act(() => Promise.resolve(work()))));

const reactAssertion = (assertion: () => void): Effect.Effect<void, Cause.UnknownError> =>
  Effect.tryPromise(() => Promise.resolve(act(() => vi.waitFor(assertion))));

const click = (container: HTMLElement, label: string): Effect.Effect<void, Cause.UnknownError> =>
  reactWork(() => {
    const button = Array.from(container.querySelectorAll("button")).find(
      (candidate) =>
        candidate.textContent === label || candidate.getAttribute("aria-label") === label
    );

    if (button === undefined) throw new Error(`Missing ${label}`);
    button.click();
  });

const popupFrame = (): Window => {
  const frame = document.createElement("iframe");
  document.body.append(frame);

  if (frame.contentWindow === null) throw new Error("Missing popup window");

  return frame.contentWindow;
};

const closedPopup = (): Window => {
  const target = popupFrame();

  const location = { replace: (): void => undefined };

  return new Proxy(target, {
    get: (window, property): boolean | typeof location | (() => void) => {
      if (property === "closed") return true;

      if (property === "location") return location;

      if (property === "close") return (): void => window.close();

      throw new Error("Unexpected window property " + String(property));
    },
  });
};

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
});

type LoginHarness = Readonly<{
  container: HTMLDivElement;
  payloads: Array<Readonly<{ path: string; payload: unknown }>>;
  session: SessionContextValue & Readonly<{ logins: number }>;
}>;

const renderLogin = Effect.fn(function* (
  input: Readonly<{
    complete: Reply;
    verification: ReadonlyArray<Verification>;
    redeem: Reply;
    popup: "frame" | "blocked" | "closed";
  }> = {
    complete: approved,
    verification: ["verified"],
    redeem: { status: 200, body: { status: "authenticated" } },
    popup: "frame",
  }
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(window, "open").mockImplementation(() => {
    if (input.popup === "blocked") return null;

    return input.popup === "closed" ? closedPopup() : popupFrame();
  });
  const now = yield* DateTime.now;
  const payloads: Array<Readonly<{ path: string; payload: unknown }>> = [];
  const httpClient = fakeTransport(providerReplies({ ...input, now }), payloads);
  const apiClient = makeFidyClient({ apiOrigin, httpClient });
  const webAuthClient = makeWebAuthClient({ apiOrigin, httpClient });

  const registry = yield* Effect.acquireRelease(
    Effect.sync(() => AtomRegistry.make()),
    (created) => Effect.sync(() => created.dispose())
  );

  const router = createRouter({
    routeTree: createRootRoute({ component: LoginPage }),
    context: { apiClient, webAuthClient },
    history: createMemoryHistory(),
  });

  const session = {
    authentication: "signed-out" as const,
    logins: 0,
    completeLogin(): void {
      this.logins += 1;
    },
    completeLogout: (): void => undefined,
    expireAuthentication: (): void => undefined,
    replaceAuthenticationLifetime: (): void => undefined,
  };

  const container = document.createElement("div");
  document.body.append(container);

  const root = yield* Effect.acquireRelease(
    Effect.sync(() => createRoot(container)),
    (created) => reactWork(() => created.unmount()).pipe(Effect.orDie)
  );

  const tree = (): ReactElement =>
    createElement(
      SessionContext.Provider,
      { value: Option.some(session) },
      createElement(
        RegistryContext.Provider,
        { value: registry },
        createElement(RouterProvider, { router })
      )
    );

  yield* Effect.tryPromise(() => router.load());
  yield* reactWork(() => root.render(createElement(tree)));

  return { container, payloads, session } satisfies LoginHarness;
});

const scenario = (body: Effect.Effect<void, Cause.UnknownError, Scope.Scope>): Promise<void> =>
  Effect.runPromise(Effect.scoped(body));

it("signs in with Google end to end and completes the login", () =>
  scenario(
    Effect.gen(function* () {
      const { container, session, payloads } = yield* renderLogin();

      yield* click(container, "Continuar con Google");
      yield* reactAssertion(() => expect(session.logins).toBe(1));

      const start = payloads.find((entry) => entry.path === "/web/providers/google/start");

      expect(start?.payload).toMatchObject({ intent: "login" });
    })
  ));

it("signs in with Microsoft end to end and completes the login", () =>
  scenario(
    Effect.gen(function* () {
      const { container, session, payloads } = yield* renderLogin();

      yield* click(container, "Continuar con Microsoft");
      yield* reactAssertion(() => expect(session.logins).toBe(1));

      const start = payloads.find((entry) => entry.path === "/web/providers/microsoft/start");

      expect(start?.payload).toMatchObject({ intent: "login" });
    })
  ));

it("keeps the login form visible with a waiting label on the clicked button", () =>
  scenario(
    Effect.gen(function* () {
      const { container } = yield* renderLogin({
        complete: approved,
        verification: ["pending", "pending", "verified"],
        redeem: redeemedReply,
        popup: "frame",
      });

      yield* click(container, "Continuar con Google");
      yield* reactAssertion(() =>
        expect(container.textContent).toContain("Esperando confirmación")
      );

      const google = Array.from(container.querySelectorAll("button")).find((button) =>
        button.textContent.includes("Esperando confirmación")
      );

      expect(google?.getAttribute("aria-busy")).toBe("true");
      expect(container.textContent).toContain("Correo verificado");
    })
  ));

it("cannot start signup without the Consent revision shown on screen", () =>
  scenario(
    Effect.gen(function* () {
      const { container } = yield* renderLogin();

      yield* click(container, "Crea tu cuenta");
      yield* reactAssertion(() =>
        expect(container.textContent).toContain("Acepto el tratamiento de datos")
      );

      const google = Array.from(container.querySelectorAll("button")).find(
        (button) => button.textContent === "Continuar con Google"
      );

      expect(google?.disabled).toBe(true);
    })
  ));

it("signs up with the shown Consent revision and discloses the BackupRecoveryCode", () =>
  scenario(
    Effect.gen(function* () {
      const { container, session, payloads } = yield* renderLogin({
        complete: created,
        verification: ["verified"],
        redeem: redeemedReply,
        popup: "frame",
      });

      yield* click(container, "Crea tu cuenta");
      yield* reactAssertion(() =>
        expect(container.textContent).toContain("Acepto el tratamiento de datos")
      );
      yield* reactWork(() => {
        const check = container.querySelector<HTMLButtonElement>(
          "[data-provider-consent-check] [data-slot='checkbox']"
        );

        if (check === null) throw new Error("Missing consent check");
        check.click();
      });
      yield* click(container, "Continuar con Google");

      yield* reactAssertion(() => expect(container.textContent).toContain(recoveryCode));

      const start = payloads.find((entry) => entry.path === "/web/providers/google/start");

      expect(start?.payload).toMatchObject({
        intent: "signup",
        consentRevision: disclosureRevision,
      });

      yield* click(container, "Ya lo guardé");
      yield* reactAssertion(() => expect(session.logins).toBe(1));
    })
  ));

it("warns when the browser blocks the popup", () =>
  scenario(
    Effect.gen(function* () {
      const { container } = yield* renderLogin({
        complete: approved,
        verification: ["verified"],
        redeem: redeemedReply,
        popup: "blocked",
      });

      yield* click(container, "Continuar con Google");
      yield* reactAssertion(() =>
        expect(container.querySelector("[data-provider-feedback]")?.textContent).toContain(
          "Ventana bloqueada"
        )
      );

      expect(container.querySelector("[data-provider-feedback]")?.getAttribute("role")).toBe(
        "note"
      );
    })
  ));

it("warns when the person cancels the provider sign-in", () =>
  scenario(
    Effect.gen(function* () {
      const { container } = yield* renderLogin({
        complete: approved,
        verification: ["verified"],
        redeem: redeemedReply,
        popup: "closed",
      });

      yield* click(container, "Continuar con Google");
      yield* reactAssertion(() =>
        expect(container.querySelector("[data-provider-feedback]")?.textContent).toContain(
          "Acceso cancelado"
        )
      );

      expect(container.querySelector("[data-provider-feedback]")?.getAttribute("role")).toBe(
        "note"
      );
    })
  ));

it("reports a refused sign-in as an error", () =>
  scenario(
    Effect.gen(function* () {
      const { container } = yield* renderLogin({
        complete: approved,
        verification: ["rejected"],
        redeem: redeemedReply,
        popup: "frame",
      });

      yield* click(container, "Continuar con Google");
      yield* reactAssertion(() =>
        expect(container.querySelector("[data-provider-feedback]")?.textContent).toContain(
          "No se completó el acceso"
        )
      );

      expect(container.querySelector("[data-provider-feedback]")?.getAttribute("role")).toBe(
        "alert"
      );
    })
  ));

it("warns when the outcome is uncertain after the final request", () =>
  scenario(
    Effect.gen(function* () {
      const { container } = yield* renderLogin({
        complete: approved,
        verification: ["verified"],
        redeem: { status: 500, body: {} },
        popup: "frame",
      });

      yield* click(container, "Continuar con Google");
      yield* reactAssertion(() =>
        expect(container.querySelector("[data-provider-feedback]")?.textContent).toContain(
          "No pudimos confirmar el acceso"
        )
      );

      expect(container.querySelector("[data-provider-feedback]")?.getAttribute("role")).toBe(
        "note"
      );
    })
  ));
