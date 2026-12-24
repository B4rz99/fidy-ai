import { RegistryContext } from "@effect/atom-react";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { type Cause, DateTime, Effect, Layer, Option } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { AtomRegistry } from "effect/reactivity";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { createWebRouter } from "@/app/routes";
import { SessionContext } from "@/session/session-context";
import { makeFidyClient, makeWebAuthClient } from "@/transport/client";
import { makeHostedTurnClient } from "@/transport/hosted-turn-client";
import { reactRendered } from "../../support/transitions";

const reactWork = (work: () => void): Effect.Effect<void, Cause.UnknownError> =>
  Effect.tryPromise(() => Promise.resolve(act(() => Promise.resolve(work()))));

const serverAheadMilliseconds = 1400;

const pairingTransport = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((request) =>
    Effect.map(DateTime.now, (now) =>
      HttpClientResponse.fromWeb(
        request,
        new URL(request.url).pathname === "/web/pairings"
          ? Response.json({
              pairingId: "30000000-0000-4000-8000-000000000001",
              privateVerifier: "v".repeat(43),
              publicCode: "BCDF-GHJK",
              confirmationNumber: 47,
              expiresAt: now.pipe(
                DateTime.add({ minutes: 10, milliseconds: serverAheadMilliseconds }),
                DateTime.formatIso
              ),
              pollingIntervalSeconds: 5,
            })
          : new Response(null, { status: 503 })
      )
    )
  )
);

const renderLogin = Effect.gen(function* () {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: (): void => undefined,
    removeEventListener: (): void => undefined,
  }));

  const options = { apiOrigin: "https://api.test.fidyapp.com", httpClient: pairingTransport };

  const registry = yield* Effect.acquireRelease(
    Effect.sync(() => AtomRegistry.make()),
    (created) => Effect.sync(() => created.dispose())
  );

  const router = createWebRouter({
    apiClient: makeFidyClient(options),
    webAuthClient: makeWebAuthClient(options),
    hostedTurnClient: makeHostedTurnClient(options),
    sessionBinding: "whatsapp-login",
    registry,
    history: Option.some(createMemoryHistory({ initialEntries: ["/login"] })),
  });

  const session = Option.some({
    authentication: "signed-out" as const,
    completeLogin: (): void => undefined,
    completeLogout: (): void => undefined,
    expireAuthentication: (): void => undefined,
    replaceAuthenticationLifetime: (): void => undefined,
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
        SessionContext.Provider,
        { value: session },
        createElement(
          RegistryContext.Provider,
          { value: registry },
          createElement(RouterProvider, { router })
        )
      )
    )
  );

  return container;
});

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it("shows and announces the number to tap in WhatsApp, and never more time than a code lasts", () =>
  Effect.gen(function* () {
    const container = yield* renderLogin;

    const whatsapp = yield* reactRendered(() => {
      const button = Array.from(container.querySelectorAll("button")).find(
        ({ textContent }) => textContent === "WhatsApp"
      );

      if (button === undefined) throw new Error("Missing WhatsApp");

      return button;
    });

    yield* reactWork(() => whatsapp.click());
    yield* reactRendered(() =>
      expect(container.textContent).toContain("Toca este número en WhatsApp 47")
    );

    expect(
      Array.from(container.querySelectorAll("[aria-live]"), ({ textContent }) => textContent)
    ).toContain("Toca este número en WhatsApp 47");
    expect(container.textContent).toContain("Código BCDF-GHJK");
    expect(container.textContent).toMatch(/Válido durante (10:00|09:5\d)/u);
  }).pipe(Effect.scoped, Effect.runPromise));
