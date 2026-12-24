import { RegistryContext } from "@effect/atom-react";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { type Cause, DateTime, Effect, Layer, Schema, type Scope } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { AtomRegistry } from "effect/reactivity";
import { type ReactElement, act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { initialApplicationValues } from "@/app/initial-values";
import { makeProviderPoller } from "@/browser/provider-popup";
import { WhatsAppFirstPrompt } from "@/features/whatsapp-connection/feature";
import { BrowserSessionBindingSchema, makeFidyClient, makeWebAuthClient } from "@/transport/client";
import { reactRendered } from "../../support/transitions";

const apiOrigin = "https://api.test.fidyapp.com";

const code = "ABCDEFGHJKMNPQRSTVWXYZ2345";

const prompt = "Registra tus gastos por WhatsApp";

type Standing =
  | Readonly<{ status: "connected" | "missing" }>
  | Readonly<{ status: "confirming"; phoneSuffix: string }>;

const missing: Standing = { status: "missing" };

type Reply = Readonly<{ status: number; body: unknown }>;

type Replies = Readonly<{ issue: Reply | "unanswered"; standing: Reply; decision: Reply }>;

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

const sessionEntry = (whatsapp: Standing): typeof BrowserSessionBindingSchema.Type =>
  Schema.decodeUnknownSync(BrowserSessionBindingSchema)({
    binding: "20000000-0000-4000-8000-000000000001",
    initial: {
      status: "Granted",
      withdrawal: null,
      profile,
      providerCredential: "established",
      whatsapp,
    },
  });

const confirming: Replies = {
  issue: { status: 200, body: { code, expiresAt: 4_102_444_800_000 } },
  standing: { status: 200, body: { status: "confirming", phoneSuffix: "4567" } },
  decision: { status: 200, body: { status: "connected" } },
};

const fakeTransport = (replies: Replies): Layer.Layer<HttpClient.HttpClient> =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) => {
      const reply = new Map([
        ["/web/whatsapp/connection", replies.issue],
        ["/web/whatsapp/connection/standing", replies.standing],
        ["/web/whatsapp/connection/decision", replies.decision],
      ]).get(new URL(request.url).pathname);

      if (reply === undefined) return Effect.die(`Unexpected request ${request.url}`);

      if (reply === "unanswered") return Effect.never;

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
      (candidate) => candidate.textContent === label
    );

    if (button === undefined) throw new Error(`Missing ${label}`);
    button.focus();
    button.click();
  });

const pageHeading = "Inicio";

const otherPrompt = "Protege tu cuenta con Google o Microsoft";

const workspace = (): ReactElement =>
  createElement(
    "div",
    { className: "application-workspace" },
    createElement(WhatsAppFirstPrompt, null, createElement("p", null, otherPrompt)),
    createElement(
      "section",
      { hidden: true, inert: true },
      createElement("h1", null, "Por revisar")
    ),
    createElement("main", null, createElement("h1", null, pageHeading))
  );

const focusedText = (): string =>
  document.activeElement === null || document.activeElement === document.body
    ? "nothing focused"
    : `${document.activeElement.textContent}`;

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const renderPrompt = Effect.fn(function* (standing: Standing, replies: Replies = confirming) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const now = yield* DateTime.now;
  const httpClient = fakeTransport(replies);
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
          makePoll: makeProviderPoller,
          webAuthClient,
          initial: { binding, initial: entry.initial, receivedAt: DateTime.toEpochMillis(now) },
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

it("offers Conectar WhatsApp to a User without WhatsApp, and shows the next prompt only to one who has it", () =>
  scenario(
    Effect.gen(function* () {
      const withoutWhatsApp = yield* renderPrompt(missing);
      const withWhatsApp = yield* renderPrompt({ status: "connected" });

      expect(withoutWhatsApp.textContent).toContain(prompt);
      expect(withoutWhatsApp.textContent).not.toContain(otherPrompt);
      expect(withWhatsApp.textContent).not.toContain(prompt);
      expect(withWhatsApp.textContent).toContain(otherPrompt);
    })
  ));

it("moves focus to the main landmark when the User declines while the page has no heading", () =>
  scenario(
    Effect.gen(function* () {
      const container = yield* renderPrompt(missing);

      container.querySelector("main h1")?.remove();
      yield* click(container, "Ahora no");

      expect(container.textContent).not.toContain(prompt);
      expect(document.activeElement?.tagName).toBe("MAIN");
    })
  ));

it("opens WhatsApp with the code in a prefilled message and waits for it", () =>
  scenario(
    Effect.gen(function* () {
      const container = yield* renderPrompt(missing, {
        ...confirming,
        standing: { status: 200, body: { status: "waiting", expiresAt: 4_102_444_800_000 } },
      });

      yield* click(container, "Conectar WhatsApp");
      yield* reactAssertion(() =>
        expect(container.textContent).toContain("Envía el código desde WhatsApp")
      );

      const link = new URL(`${container.querySelector("a")?.getAttribute("href")}`);

      expect(link.searchParams.get("text")).toBe(`Conectar WhatsApp ${code}`);
      expect(focusedText()).toContain(`Conectar WhatsApp ${code}`);
    })
  ));

it("asks to confirm the masked number after «Acepto» and connects only once the User confirms it", () =>
  scenario(
    Effect.gen(function* () {
      const container = yield* renderPrompt(missing);

      yield* click(container, "Conectar WhatsApp");
      yield* reactAssertion(() =>
        expect(container.textContent).toContain("¿Conectar el WhatsApp terminado en 4567?")
      );
      yield* click(container, "Sí, conectar");
      yield* reactAssertion(() => expect(focusedText()).toContain("WhatsApp conectado"));
      yield* click(container, "Entendido");

      expect(container.textContent).not.toContain(prompt);
      expect(focusedText()).toBe(pageHeading);
    })
  ));

it.each([
  ["No soy yo", { status: 200, body: { status: "cancelled" } }, "No conectamos ese WhatsApp"],
  ["Sí, conectar", { status: 409, body: { status: "expired" } }, "El código venció"],
] as const)(
  "offers a new code when the User answers %s and the connection ends without WhatsApp",
  (choice, decision, message) =>
    scenario(
      Effect.gen(function* () {
        const container = yield* renderPrompt(missing, { ...confirming, decision });

        yield* click(container, "Conectar WhatsApp");
        yield* reactAssertion(() =>
          expect(container.textContent).toContain("Confirma tu WhatsApp")
        );
        yield* click(container, choice);
        yield* reactAssertion(() =>
          expect(container.querySelector('[role="alert"]')?.textContent).toContain(message)
        );

        expect(container.textContent).toContain(prompt);
        expect(container.textContent).not.toContain("WhatsApp conectado");
      })
    )
);

it("asks a stale session to sign in again before issuing a code", () =>
  scenario(
    Effect.gen(function* () {
      const container = yield* renderPrompt(missing, {
        ...confirming,
        issue: { status: 403, body: { status: "stale" } },
      });

      yield* click(container, "Conectar WhatsApp");
      yield* reactAssertion(() =>
        expect(container.querySelector('[role="alert"]')?.textContent).toContain(
          "inicia sesión de nuevo antes de conectar tu WhatsApp"
        )
      );
    })
  ));

it("restores the masked-number confirmation from the server standing when the page reloads", () =>
  scenario(
    Effect.gen(function* () {
      const container = yield* renderPrompt({ status: "confirming", phoneSuffix: "4567" });

      expect(container.textContent).toContain("¿Conectar el WhatsApp terminado en 4567?");
      yield* click(container, "Sí, conectar");
      yield* reactAssertion(() => expect(focusedText()).toContain("WhatsApp conectado"));
    })
  ));

it("withdraws a waiting code when the User cancels it", () =>
  scenario(
    Effect.gen(function* () {
      const container = yield* renderPrompt(missing, {
        ...confirming,
        standing: { status: 200, body: { status: "waiting", expiresAt: 4_102_444_800_000 } },
        decision: { status: 200, body: { status: "withdrawn" } },
      });

      yield* click(container, "Conectar WhatsApp");
      yield* reactAssertion(() => expect(container.textContent).toContain("Cancelar"));
      yield* click(container, "Cancelar");
      yield* reactAssertion(() => expect(focusedText()).toContain("Cancelaste el código"));

      expect(container.textContent).toContain(prompt);
    })
  ));

it.each([
  ["declined", "Rechazaste la conexión en WhatsApp"],
  ["already_connected", "Ese WhatsApp ya tiene una cuenta"],
  ["phone_missing", "WhatsApp no compartió tu número"],
] as const)(
  "reports a WhatsApp-side %s as its own outcome and moves focus to it",
  (setback, message) =>
    scenario(
      Effect.gen(function* () {
        const container = yield* renderPrompt(missing, {
          ...confirming,
          standing: { status: 200, body: { status: setback } },
        });

        yield* click(container, "Conectar WhatsApp");
        yield* reactAssertion(() => expect(focusedText()).toContain(message));

        expect(container.textContent).not.toContain("El código venció");
      })
    )
);

it("announces that the code is being created without changing the Conectar WhatsApp label", () =>
  scenario(
    Effect.gen(function* () {
      const container = yield* renderPrompt(missing, {
        ...confirming,
        issue: "unanswered",
      });

      yield* click(container, "Conectar WhatsApp");

      expect(container.querySelector("output")?.textContent).toBe("Creando tu código…");
      expect(
        Array.from(container.querySelectorAll("button")).some(
          (button) => button.textContent === "Conectar WhatsApp"
        )
      ).toBe(true);
    })
  ));

it("gives a stale session a way to sign in again", () =>
  scenario(
    Effect.gen(function* () {
      const container = yield* renderPrompt(missing, {
        ...confirming,
        issue: { status: 403, body: { status: "stale" } },
      });

      yield* click(container, "Conectar WhatsApp");
      yield* reactAssertion(() =>
        expect(
          Array.from(container.querySelectorAll("a"))
            .find((link) => link.textContent === "Iniciar sesión de nuevo")
            ?.getAttribute("href")
        ).toBe("/login")
      );
    })
  ));
