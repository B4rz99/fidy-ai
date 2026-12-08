import { Effect, Layer, Option, Predicate, Schema } from "effect";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import { AtomRegistry } from "effect/reactivity";
import { it } from "@effect/vitest";
import { afterEach, expect, vi } from "vitest";
import { OAuthReview, makeWebAuthClient } from "@/transport/client";
import { type ProviderPopup, type ProviderPopupOpener } from "@/browser/provider-popup";
import {
  type ReviewTask,
  type ReviewTaskActions,
  ReviewTaskState,
  initialReviewSelection,
  openReviewTask,
} from "@/features/oauth-connections/review-task";

const resources: Array<() => void> = [];

const noPopup = (): Option.Option<ProviderPopup> => Option.none();

let openPopup: ProviderPopupOpener = noPopup;

const currentPopup = (): Option.Option<ProviderPopup> => openPopup();

afterEach(() => {
  resources.reverse().forEach((dispose) => dispose());
  resources.length = 0;
  vi.useRealTimers();
  vi.restoreAllMocks();
  openPopup = noPopup;
});

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const pendingOf = (state: ReviewTaskState): string =>
  "pendingProvider" in state
    ? Option.match(state.pendingProvider, {
        onNone: () => "none",
        onSome: (provider) => provider,
      })
    : "none";

const requestId = "10000000-0000-4000-8000-000000000001";

const callback = "http://127.0.0.1:3456/callback?code=one-use-callback&state=reviewed-state";

const review = Schema.decodeSync(OAuthReview)({
  requestId,
  claimedClientName: "Agente",
  scopes: ["read"],
  permissions: [{ scope: "read", label: "Leer", description: "Consultar" }],
  reviewedAt: "2026-11-10T13:00:00Z",
  requestExpiresAt: "2026-11-10T13:15:00Z",
  connectAvailable: true,
  visitor: "signed-in-user",
  consentRevision: "web-provider-2026-10-09-browser-agents",
  consentText: "Fidy usa tus datos para proteger tu cuenta y organizar tus finanzas.",
  consentPolicyUrl: "https://fidyapp.com/privacidad",
  defaultLifetimeDays: 365,
});

type Reply = Readonly<{ body: Schema.Json; status: number; wait: Promise<void> }>;

const approved: Reply = {
  body: { connectionId: requestId, callback },
  status: 200,
  wait: Promise.resolve(),
};

type ReviewTaskFixture = Readonly<{
  task: ReviewTask;
  registry: AtomRegistry.AtomRegistry;
  sent: Array<string>;
  payloads: Array<unknown>;
  state: () => ReviewTaskState;
  actions: () => ReviewTaskActions;
  dispose: () => void;
  mount: () => void;
}>;

const fixture = (
  navigate: (destination: string) => void,
  replies: ReadonlyArray<Reply> = [approved],
  subject: OAuthReview = review
): ReviewTaskFixture => {
  vi.useFakeTimers();
  vi.setSystemTime(1794315600000);
  const sent: Array<string> = [];
  const payloads: Array<unknown> = [];

  const http = HttpClient.make((request) => {
    const path = new URL(request.url).pathname;
    const reply = replies[sent.length] ?? approved;
    sent.push(path);

    if (
      Predicate.isTagged("Uint8Array")(request.body) &&
      request.body.contentType === "application/json"
    ) {
      payloads.push(JSON.parse(request.body.text ?? ""));
    }

    return Effect.tryPromise({
      try: () => reply.wait,
      catch: () =>
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({
            request,
            description: "synthetic unavailable response",
          }),
        }),
    }).pipe(
      Effect.as(
        HttpClientResponse.fromWeb(
          request,
          new Response(encodeJson(reply.body), {
            status: reply.status,
            headers: { "content-type": "application/json" },
          })
        )
      )
    );
  });

  const client = makeWebAuthClient({
    apiOrigin: "https://api.test.fidyapp.com",
    httpClient: Layer.succeed(HttpClient.HttpClient, http),
  });

  let state: ReviewTaskState = initialReviewSelection(subject);

  const options = {
    client,
    initial: initialReviewSelection(subject),
    onChange: (next: ReviewTaskState): void => {
      state = next;
    },
    navigate,
    openPopup: currentPopup,
  };

  state = options.initial;
  const task = openReviewTask(options);
  const registry = AtomRegistry.make();

  const dispatch: Parameters<typeof task.actions>[1] = (decision) =>
    registry.set(task.atom, decision);

  let unmount = task.mount();
  resources.push(
    () => registry.dispose(),
    registry.mount(task.atom),
    () => unmount()
  );

  return {
    task,
    dispose: (): void => unmount(),
    mount: (): void => {
      unmount = task.mount();
    },
    registry,
    sent,
    payloads,
    state: (): ReviewTaskState => state,
    actions: (): ReviewTaskActions => task.actions(state, dispatch),
  };
};

const unknownReview = Schema.decodeSync(OAuthReview)({
  ...Schema.encodeSync(OAuthReview)(review),
  visitor: "unknown",
  defaultLifetimeDays: 7,
});

const pairingReply: Reply = {
  body: {
    pairingId: requestId,
    privateVerifier: "a".repeat(43),
    publicCode: "BCDF-GHJK",
    expiresAt: "2026-11-10T13:10:00Z",
    pollingIntervalSeconds: 5,
  },
  status: 200,
  wait: Promise.resolve(),
};

const providerReplies = (outcome: "verified" | "rejected"): ReadonlyArray<Reply> => [
  pairingReply,
  {
    body: { authorizationUrl: "https://provider.test/authorize" },
    status: 200,
    wait: Promise.resolve(),
  },
  { body: { status: outcome }, status: 200, wait: Promise.resolve() },
  {
    body: { status: "connected", connectionId: requestId, callback },
    status: 200,
    wait: Promise.resolve(),
  },
];

type PopupFixture = Readonly<{
  popup: ProviderPopup;
  close: ReturnType<typeof vi.fn>;
}>;

const popupFixture = (): PopupFixture => {
  const popup: ProviderPopup = {
    closed: false,
    close: () => undefined,
    location: { replace: vi.fn() },
  };

  const close = vi.fn(() => {
    popup.closed = true;
  });

  popup.close = close;
  openPopup = (): Option.Option<ProviderPopup> => Option.some(popup);

  return { popup, close };
};

it("uses the server-provided duration preselection", () => {
  const current = fixture(() => undefined);
  const initial = initialReviewSelection(unknownReview);

  expect(initial.days).toBe(7);
  expect(current.state()).toEqual(initialReviewSelection(review));
});

it.effect("signs up through a provider inside the review and hands off the returned callback", () =>
  Effect.gen(function* () {
    const assigned: Array<string> = [];
    const { close } = popupFixture();

    const current = fixture(
      (destination) => {
        assigned.push(destination);
      },
      providerReplies("verified"),
      unknownReview
    );

    current.actions().acceptConsent(true);
    current.actions().connectProvider("google");
    expect(current.state()._tag).toBe("Connecting");
    expect(pendingOf(current.state())).toBe("google");
    yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(2000));

    expect(current.sent).toEqual([
      "/web/pairings",
      "/web/providers/google/start",
      "/web/providers/google/status",
      "/web/providers/google/complete",
    ]);
    expect(assigned).toEqual([callback]);
    expect(close).toHaveBeenCalled();
    expect(current.state()).toEqual(ReviewTaskState.Redirecting());
  })
);

it.effect("does not start a provider signup until Consent is ticked", () =>
  Effect.gen(function* () {
    popupFixture();
    const current = fixture(() => undefined, providerReplies("verified"), unknownReview);

    current.actions().connectProvider("google");
    yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(2000));

    expect(current.sent).toEqual([]);
    expect(current.state()._tag).toBe("Reviewing");
    expect(current.state()).toMatchObject({ consentAccepted: false });
  })
);

it.effect("keeps a provider failure reviewable and reports a blocked popup without a request", () =>
  Effect.gen(function* () {
    const { close } = popupFixture();
    const failed = fixture(() => undefined, providerReplies("rejected"), unknownReview);

    failed.actions().acceptConsent(true);
    failed.actions().connectProvider("microsoft");
    expect(failed.state()._tag).toBe("Connecting");
    expect(pendingOf(failed.state())).toBe("microsoft");
    yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(2000));
    expect(failed.sent).toEqual([
      "/web/pairings",
      "/web/providers/microsoft/start",
      "/web/providers/microsoft/status",
    ]);
    expect(failed.state()._tag).toBe("Reviewing");
    expect(failed.state()).toMatchObject({ providerIssue: Option.some("failed" as const) });
    expect(pendingOf(failed.state())).toBe("none");
    expect(close).toHaveBeenCalled();

    openPopup = noPopup;
    const blocked = fixture(() => undefined, [], unknownReview);
    blocked.actions().acceptConsent(true);
    blocked.actions().connectProvider("google");
    expect(blocked.sent).toEqual([]);
    expect(blocked.state()._tag).toBe("Reviewing");
    expect(blocked.state()).toMatchObject({
      providerIssue: Option.some("popupBlocked" as const),
    });
  })
);

it.effect(
  "preselects the requested scopes with a 365 day lifetime and submits the resulting expiration",
  () =>
    Effect.gen(function* () {
      const current = fixture(() => undefined);
      expect(initialReviewSelection(review).days).toBe(365);
      expect(current.state()).toEqual(initialReviewSelection(review));
      current.actions().connect();
      yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(0));
      expect(current.sent).toEqual(["/web/oauth/connect"]);
      expect(current.payloads).toEqual([
        {
          choice: {
            requestId,
            scopes: ["read"],
            lifetimeDays: 365,
            reviewedAt: "2026-11-10T13:00:00.000Z",
            expiresAt: "2027-11-10T13:00:00.000Z",
          },
        },
      ]);
    })
);

it.effect(
  "keeps a decoded approval unresolved when exact callback navigation throws without replay or disclosure",
  () =>
    Effect.gen(function* () {
      const assigned: Array<string> = [];

      const current = fixture((destination) => {
        assigned.push(destination);
        throw new Error(destination);
      });

      const retained = current.actions();
      retained.connect();
      yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(0));
      expect(assigned).toEqual([callback]);
      expect(current.state()).toEqual(ReviewTaskState.Uncertain());
      retained.connect();
      current.actions().connect();
      current.actions().cancel();
      yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(0));
      expect(current.sent).toEqual(["/web/oauth/connect"]);
      expect(encodeJson(current.registry.get(current.task.atom))).not.toContain("one-use-callback");
      expect(encodeJson(current.state())).not.toContain("one-use-callback");
    })
);

it.effect(
  "retired review owners cannot redirect a replacement mount after an already submitted approval settles",
  () =>
    Effect.gen(function* () {
      const { promise: wait, resolve: release } = Promise.withResolvers<void>();
      const assigned: Array<string> = [];

      const current = fixture(
        (destination) => {
          assigned.push(destination);
        },
        [{ ...approved, wait }]
      );

      current.actions().connect();
      yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(0));
      expect(current.sent).toEqual(["/web/oauth/connect"]);
      current.dispose();
      current.mount();
      release();
      yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(0));
      expect(assigned).toEqual([]);
      current.actions().connect();
      yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(0));
      expect(current.sent).toEqual(["/web/oauth/connect"]);
    })
);

it.effect.each(["pagehide", "fidy:authentication-ended"])(
  "retirement on %s fences late approval navigation before React unmount",
  (event) =>
    Effect.gen(function* () {
      const { promise: wait, resolve: release } = Promise.withResolvers<void>();
      const assigned: Array<string> = [];

      const current = fixture(
        (destination) => {
          assigned.push(destination);
        },
        [{ ...approved, wait }]
      );

      current.actions().connect();
      yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(0));
      window.dispatchEvent(new Event(event));
      release();
      yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(0));
      expect(assigned).toEqual([]);
      expect(current.sent).toEqual(["/web/oauth/connect"]);
    })
);

it.effect(
  "fresh eligibility requires a new explicit decision and never revives captured actions from the old review",
  () =>
    Effect.gen(function* () {
      const assigned: Array<string> = [];

      const current = fixture(
        (destination) => {
          assigned.push(destination);
        },
        [
          { body: { error: "temporarily_unavailable" }, status: 503, wait: Promise.resolve() },
          {
            body: yield* Schema.encodeEffect(OAuthReview)(review),
            status: 200,
            wait: Promise.resolve(),
          },
          approved,
        ]
      );

      const retired = current.actions();
      retired.cancel();
      yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(0));
      current.actions().readAgain();
      yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(0));
      retired.connect();
      retired.cancel();
      retired.toggle("read", false);
      yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(0));
      expect(current.sent).toEqual(["/web/oauth/cancel", "/web/oauth/review"]);
      expect(assigned).toEqual([]);
      current.actions().connect();
      yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(0));
      expect(current.sent).toEqual([
        "/web/oauth/cancel",
        "/web/oauth/review",
        "/web/oauth/connect",
      ]);
      expect(assigned).toEqual([callback]);
    })
);

it.effect(
  "normal callback assignment remains a one-way handoff without token exchange or retained callback material",
  () =>
    Effect.gen(function* () {
      const assigned: Array<string> = [];

      const current = fixture((destination) => {
        assigned.push(destination);
      });

      current.actions().connect();
      yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(0));
      current.actions().connect();
      current.actions().readAgain();
      current.actions().cancel();
      yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(0));
      expect(assigned).toEqual([callback]);
      expect(current.sent).toEqual(["/web/oauth/connect"]);
      expect(current.state()).toEqual(ReviewTaskState.Redirecting());
      expect(encodeJson(current.state())).not.toContain("one-use-callback");
      expect(encodeJson(current.registry.get(current.task.atom))).not.toContain("one-use-callback");
    })
);

it.effect("a malformed approval result cannot navigate or permit another approval", () =>
  Effect.gen(function* () {
    const assigned: Array<string> = [];

    const current = fixture(
      (destination) => {
        assigned.push(destination);
      },
      [{ body: { connectionId: requestId }, status: 200, wait: Promise.resolve() }]
    );

    current.actions().connect();
    yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(0));
    current.actions().connect();
    current.actions().readAgain();
    yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(0));
    expect(assigned).toEqual([]);
    expect(current.sent).toEqual(["/web/oauth/connect"]);
    expect(current.state()).toEqual(ReviewTaskState.Uncertain());
  })
);

it.effect(
  "a fresh eligibility response from a retired mount cannot restore action-ready review",
  () =>
    Effect.gen(function* () {
      const { promise: wait, resolve: release } = Promise.withResolvers<void>();

      const current = fixture(
        () => undefined,
        [
          { body: { error: "temporarily_unavailable" }, status: 503, wait: Promise.resolve() },
          { body: yield* Schema.encodeEffect(OAuthReview)(review), status: 200, wait },
        ]
      );

      current.actions().cancel();
      yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(0));
      current.actions().readAgain();
      yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(0));
      current.dispose();
      current.mount();
      release();
      yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(0));
      current.actions().connect();
      yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(0));
      expect(current.state()).toEqual(ReviewTaskState.Unavailable());
      expect(current.sent).toEqual(["/web/oauth/cancel", "/web/oauth/review"]);
    })
);
