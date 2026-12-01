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
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { initialApplicationValues } from "@/app/initial-values";
import { ProviderLinkPrompt } from "@/features/provider-link/feature";
import { BrowserSessionBindingSchema, makeFidyClient, makeWebAuthClient } from "@/transport/client";

const apiOrigin = "https://api.test.fidyapp.com";

const recoveryCode = "ABCDE-FGHJK-LMNPQ-RSTUV-WXY23";

const prompt = "Protege tu cuenta";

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
    initial: { status: "Granted", withdrawal: null, profile, providerCredential: standing },
  });

const linked: Reply = {
  status: 200,
  body: { status: "linked", backupRecoveryCode: recoveryCode },
};

const providerReplies = (link: Reply, now: DateTime.Utc): ReadonlyMap<string, Reply> =>
  new Map([
    [
      "/web/pairings",
      {
        status: 200,
        body: {
          pairingId: "30000000-0000-4000-8000-000000000001",
          privateVerifier: "v".repeat(43),
          publicCode: "BCDF-GHJK",
          expiresAt: DateTime.formatIso(DateTime.add(now, { minutes: 10 })),
          pollingIntervalSeconds: 5,
        },
      },
    ],
    [
      "/web/providers/google/start",
      { status: 200, body: { authorizationUrl: "about:blank#authorize" } },
    ],
    ["/web/providers/google/status", { status: 200, body: { status: "verified" } }],
    ["/web/providers/google/link", link],
  ]);

const fakeTransport = (replies: ReadonlyMap<string, Reply>): Layer.Layer<HttpClient.HttpClient> =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) => {
      const reply = replies.get(new URL(request.url).pathname);

      if (reply === undefined) return Effect.die(`Unexpected request ${request.url}`);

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
      (candidate) => candidate.textContent === label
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

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const renderPrompt = Effect.fn(function* (standing: Standing, link: Reply = linked) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(window, "open").mockReturnValue(popupFrame());
  const now = yield* DateTime.now;
  const httpClient = fakeTransport(providerReplies(link, now));
  const apiClient = makeFidyClient({ apiOrigin, httpClient });
  const webAuthClient = makeWebAuthClient({ apiOrigin, httpClient });
  const entry = sessionEntry(standing);

  const registry = yield* Effect.acquireRelease(
    Effect.sync(() =>
      AtomRegistry.make({
        initialValues: initialApplicationValues({
          apiClient,
          webAuthClient,
          initial: {
            binding: entry.binding ?? "none",
            initial: entry.initial,
            receivedAt: DateTime.toEpochMillis(now),
          },
        }),
      })
    ),
    (created) => Effect.sync(() => created.dispose())
  );

  const router = createRouter({
    routeTree: createRootRoute({ component: ProviderLinkPrompt }),
    context: { apiClient, webAuthClient },
    history: createMemoryHistory(),
  });

  const container = document.createElement("div");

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
  Effect.runPromise(Effect.scoped(body));

it("prompts a User without a ProviderCredential to link on first web access, and not one who has one", () =>
  scenario(
    Effect.gen(function* () {
      expect((yield* renderPrompt("missing")).textContent).toContain(prompt);
      expect((yield* renderPrompt("established")).textContent).not.toContain(prompt);
    })
  ));

it("hides the prompt for the mounted page when the User chooses Ahora no", () =>
  scenario(
    Effect.gen(function* () {
      const container = yield* renderPrompt("missing");

      yield* click(container, "Ahora no");

      expect(container.textContent).not.toContain(prompt);
    })
  ));

it("shows the BackupRecoveryCode once after linking and removes it with the prompt once saved", () =>
  scenario(
    Effect.gen(function* () {
      const container = yield* renderPrompt("missing");

      yield* click(container, "Vincular con Google");
      yield* reactAssertion(() => expect(container.textContent).toContain(recoveryCode));
      yield* click(container, "Ya lo guardé");

      expect(container.textContent).not.toContain(recoveryCode);
      expect(container.textContent).not.toContain(prompt);
    })
  ));

it.each([
  [409, "owned", "Esa cuenta ya pertenece a otro usuario de Fidy."],
  [409, "linked", "Tu cuenta de Fidy ya tiene Google o Microsoft vinculado."],
  [403, "stale", "Por seguridad, inicia sesión de nuevo antes de vincular tu cuenta."],
])("explains a %s %s link refusal without disclosing a code", (status, refusal, message) =>
  scenario(
    Effect.gen(function* () {
      const container = yield* renderPrompt("missing", { status, body: { status: refusal } });

      yield* click(container, "Vincular con Google");
      yield* reactAssertion(() => expect(container.textContent).toContain(message));

      expect(container.textContent).not.toContain(recoveryCode);
    })
  )
);
