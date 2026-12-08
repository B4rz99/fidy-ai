import { Effect, Layer, Option, Predicate, Schema } from "effect";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import { Atom, AtomRegistry } from "effect/reactivity";
import { it } from "@effect/vitest";
import { afterEach, expect, vi } from "vitest";
import { openProviderPopup } from "@/features/provider-sign-in/popup";
import {
  ProviderPurpose,
  type ProviderResult,
  ProviderSignInState,
  issueSeverity,
  openProviderSignIn,
} from "@/features/provider-sign-in/sign-in";
import type { ProviderSignInOwner } from "@/features/provider-sign-in/sign-in";
import {
  type AuthenticationProvider,
  OAuthReviewChoice,
  makeWebAuthClient,
} from "@/transport/client";

const resources: Array<() => void> = [];

afterEach(() => {
  resources.reverse().forEach((dispose) => dispose());
  resources.length = 0;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const requestId = "10000000-0000-4000-8000-000000000001";

const callback = "http://127.0.0.1:3456/callback?code=one-use-callback&state=reviewed-state";

const revision = "web-provider-2026-10-09-browser-agents";

const choice = Schema.decodeSync(OAuthReviewChoice)({
  requestId,
  scopes: ["read"],
  lifetimeDays: 365,
  reviewedAt: "2026-11-10T13:00:00Z",
  expiresAt: "2027-11-10T13:00:00Z",
});

const approvalPurpose = ProviderPurpose.Approval({ choice });

type Reply = Readonly<{ body: Schema.Json; status: number; wait: Promise<void> }>;

const immediate = (body: Schema.Json, status = 200): Reply => ({
  body,
  status,
  wait: Promise.resolve(),
});

const pairingReply: Reply = immediate({
  pairingId: requestId,
  privateVerifier: "a".repeat(43),
  publicCode: "BCDF-GHJK",
  expiresAt: "2026-11-10T13:10:00Z",
  pollingIntervalSeconds: 5,
});

const startedReply = (provider: AuthenticationProvider): Reply =>
  immediate({ authorizationUrl: `https://provider.test/${provider}/authorize` });

const statusReply = (outcome: "verified" | "rejected" | "pending"): Reply =>
  immediate({ status: outcome });

const connectedReply: Reply = immediate({ connectionId: requestId, callback });

const approvalReplies = (outcome: "verified" | "rejected"): ReadonlyArray<Reply> => [
  pairingReply,
  startedReply("google"),
  statusReply(outcome),
  connectedReply,
];

const transportLoss = (): Reply => {
  const wait = Promise.reject(new Error("synthetic transport loss"));
  wait.catch(() => undefined);

  return { body: {}, status: 500, wait };
};

type OwnerFixture = Readonly<{
  owner: ProviderSignInOwner;
  registry: AtomRegistry.AtomRegistry;
  sent: Array<string>;
  payloads: Array<unknown>;
  state: () => ProviderSignInState;
  settled: Array<ProviderResult>;
  choose: (
    provider: AuthenticationProvider,
    purpose: ProviderPurpose,
    revisionValue?: Option.Option<string>
  ) => void;
  cancel: () => void;
  acknowledge: () => void;
  reset: () => void;
  unmount: () => void;
}>;

const fixture = (
  replies: ReadonlyArray<Reply>,
  options?: Readonly<{ onAuthenticated: () => void }>
): OwnerFixture => {
  vi.useFakeTimers();
  vi.setSystemTime(1794315600000);
  const sent: Array<string> = [];
  const payloads: Array<unknown> = [];
  const settled: Array<ProviderResult> = [];

  const http = HttpClient.make((request) => {
    const path = new URL(request.url).pathname;

    const reply =
      replies[sent.length] ??
      replies[replies.length - 1] ??
      immediate({ error: "unexpected" }, 500);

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

  let state: ProviderSignInState = ProviderSignInState.Ready({
    issue: Option.none(),
    last: Option.none(),
  });

  const owner = openProviderSignIn({
    client,
    onSettled: (result) => {
      settled.push(result);
    },
    onAuthenticated: options?.onAuthenticated ?? ((): void => undefined),
  });

  const unsubscribe = owner.subscribe(() => {
    state = owner.state();
  });

  const registry = AtomRegistry.make();

  const unmount = owner.mount(() => registry.set(owner.atom, Atom.Interrupt));
  resources.push(
    () => registry.dispose(),
    registry.mount(owner.atom),
    () => unmount(),
    unsubscribe
  );

  return {
    owner,
    registry,
    sent,
    payloads,
    state: () => state,
    settled,
    choose: (provider, purpose, revisionValue = Option.some(revision)): void => {
      const popup = openProviderPopup();

      if (Option.isNone(popup)) {
        owner.popupBlocked(provider);

        return;
      }

      const command = owner.begin({
        provider,
        purpose,
        revision: revisionValue,
        popup: popup.value,
      });

      if (Option.isSome(command)) registry.set(owner.atom, command.value);
    },
    cancel: (): void => {
      if (owner.cancel()) registry.set(owner.atom, Atom.Interrupt);
    },
    acknowledge: (): void => {
      const command = owner.acknowledge();

      if (Option.isSome(command)) registry.set(owner.atom, command.value);
    },
    reset: (): void => {
      if (owner.reset()) registry.set(owner.atom, Atom.Interrupt);
    },
    unmount,
  };
};

const popupFrame = (): Window => {
  const frame = document.createElement("iframe");
  document.body.append(frame);

  if (frame.contentWindow === null) throw new Error("Missing popup window");

  return frame.contentWindow;
};

const openPopup = (): void => {
  vi.spyOn(window, "open").mockReturnValue(popupFrame());
};

it.effect("signs up through a provider inside the review and hands off the returned callback", () =>
  Effect.gen(function* () {
    openPopup();
    const current = fixture(approvalReplies("verified"));

    current.choose("google", approvalPurpose);
    expect(current.state()._tag).toBe("Pending");
    yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(2000));

    expect(current.sent).toEqual([
      "/web/pairings",
      "/web/providers/google/start",
      "/web/providers/google/status",
      "/web/oauth/connect",
    ]);
    expect(current.payloads[0]).toMatchObject({
      intent: "oauth",
      consentRevision: revision,
      requestId,
    });
    expect(current.payloads[2]).toMatchObject({
      choice: {
        requestId,
        scopes: ["read"],
        lifetimeDays: 365,
        reviewedAt: "2026-11-10T13:00:00.000Z",
        expiresAt: "2027-11-10T13:00:00.000Z",
      },
      provider: { provider: "google", pairingId: requestId },
    });
    expect(current.state()._tag).toBe("Settled");
    expect(current.settled).toHaveLength(1);
    expect(current.settled[0]?._tag).toBe("Connected");
  })
);

it("reports a blocked popup as a warning without sending any request", () => {
  vi.spyOn(window, "open").mockReturnValue(null);
  const current = fixture([]);

  current.choose("google", approvalPurpose);

  expect(current.sent).toEqual([]);
  const state = current.state();
  expect(state._tag).toBe("Ready");
  expect(ProviderSignInState.$is("Ready")(state) && state.issue).toEqual(
    Option.some("popupBlocked" as const)
  );
  expect(issueSeverity.popupBlocked).toBe("warning");
});

it.effect("keeps a rejected verification reviewable and closes the popup", () =>
  Effect.gen(function* () {
    openPopup();
    const current = fixture(approvalReplies("rejected"));

    current.choose("microsoft", approvalPurpose);
    expect(current.state()._tag).toBe("Pending");
    yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(2000));

    expect(current.sent).toEqual([
      "/web/pairings",
      "/web/providers/microsoft/start",
      "/web/providers/microsoft/status",
    ]);
    const state = current.state();
    expect(state._tag).toBe("Ready");
    expect(ProviderSignInState.$is("Ready")(state) && state.issue).toEqual(
      Option.some("refused" as const)
    );
    expect(issueSeverity.refused).toBe("error");
  })
);

it.effect("a transport failure losing the approval response is uncertain", () =>
  Effect.gen(function* () {
    openPopup();

    const current = fixture([
      pairingReply,
      startedReply("google"),
      statusReply("verified"),
      transportLoss(),
    ]);

    current.choose("google", approvalPurpose);
    yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(2000));

    const state = current.state();
    expect(state._tag).toBe("Ready");
    expect(ProviderSignInState.$is("Ready")(state) && state.issue).toEqual(
      Option.some("uncertain" as const)
    );
    expect(current.settled).toEqual([]);
  })
);

it.effect("an undeclared connect failure is uncertain rather than refused", () =>
  Effect.gen(function* () {
    openPopup();

    const current = fixture([
      pairingReply,
      startedReply("google"),
      statusReply("verified"),
      immediate({ error: "unexpected_future_refusal" }, 400),
    ]);

    current.choose("google", approvalPurpose);
    yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(2000));

    const state = current.state();
    expect(state._tag).toBe("Ready");
    expect(ProviderSignInState.$is("Ready")(state) && state.issue).toEqual(
      Option.some("uncertain" as const)
    );
    expect(current.settled).toEqual([]);
  })
);

it.effect.each([
  [{ error: "consent_withdrawn" }, 400, "consentWithdrawn"],
  [{ error: "unauthenticated" }, 401, "refused"],
  [{ error: "slow_down" }, 429, "refused"],
  [{ error: "temporarily_unavailable" }, 503, "refused"],
] as const)("maps the connect refusal %o to the %s issue", ([body, status, issue]) =>
  Effect.gen(function* () {
    openPopup();

    const current = fixture([
      pairingReply,
      startedReply("google"),
      statusReply("verified"),
      immediate(body, status),
    ]);

    current.choose("google", approvalPurpose);
    yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(2000));

    const state = current.state();
    expect(state._tag).toBe("Ready");
    expect(ProviderSignInState.$is("Ready")(state) && state.issue).toEqual(Option.some(issue));
  })
);

it.effect("an invalid review settles as unavailable", () =>
  Effect.gen(function* () {
    openPopup();

    const current = fixture([
      pairingReply,
      startedReply("google"),
      statusReply("verified"),
      immediate({ error: "invalid_request" }, 400),
    ]);

    current.choose("google", approvalPurpose);
    yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(2000));

    expect(current.state()._tag).toBe("Settled");
    expect(current.settled.map((result) => result._tag)).toEqual(["ReviewUnavailable"]);
  })
);

it.effect("cancelling before the final request is a warning cancellation", () =>
  Effect.gen(function* () {
    openPopup();
    const { promise: wait } = Promise.withResolvers<void>();

    const current = fixture([
      pairingReply,
      startedReply("google"),
      { body: { status: "pending" }, status: 200, wait },
    ]);

    current.choose("google", approvalPurpose);
    yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(2000));
    current.cancel();
    yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(2000));

    const state = current.state();
    expect(state._tag).toBe("Ready");
    expect(ProviderSignInState.$is("Ready")(state) && state.issue).toEqual(
      Option.some("cancelled" as const)
    );
    expect(issueSeverity.cancelled).toBe("warning");
    expect(current.sent).not.toContain("/web/oauth/connect");
  })
);

it.effect(
  "cancelling after the final request is uncertain about the outcome but retryable for approvals",
  () =>
    Effect.gen(function* () {
      openPopup();
      const { promise: wait, resolve: release } = Promise.withResolvers<void>();

      const current = fixture([
        pairingReply,
        startedReply("google"),
        statusReply("verified"),
        { body: { connectionId: requestId, callback }, status: 200, wait },
      ]);

      current.choose("google", approvalPurpose);
      yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(2500));
      expect(current.sent).toContain("/web/oauth/connect");
      current.cancel();
      release();
      yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(2000));

      const state = current.state();
      expect(state._tag).toBe("Ready");
      expect(ProviderSignInState.$is("Ready")(state) && state.issue).toEqual(
        Option.some("refused" as const)
      );
      expect(current.settled).toEqual([]);
    })
);

it.effect.each(["pagehide", "fidy:authentication-ended"])(
  "retirement on %s closes the popup and drops a late verification",
  (event) =>
    Effect.gen(function* () {
      const close = vi.fn();
      vi.spyOn(window, "open").mockImplementation(() => {
        const frame = popupFrame();

        return new Proxy(frame, {
          get: (target, property): (() => void) | boolean | Location => {
            if (property === "close") return close;

            if (property === "closed") return target.closed;

            if (property === "location") return target.location;

            throw new Error("Unexpected window property " + String(property));
          },
        });
      });
      const { promise: wait, resolve: release } = Promise.withResolvers<void>();

      const current = fixture([
        pairingReply,
        startedReply("google"),
        { body: { status: "verified" }, status: 200, wait },
        connectedReply,
      ]);

      current.choose("google", approvalPurpose);
      yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(2000));
      window.dispatchEvent(new Event(event));
      release();
      yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(2000));

      expect(close).toHaveBeenCalled();
      expect(current.state()._tag).toBe("Pending");
      expect(current.settled).toEqual([]);
    })
);

it.effect("retirement on unmount interrupts verification polling", () =>
  Effect.gen(function* () {
    openPopup();

    const current = fixture([pairingReply, startedReply("google"), statusReply("pending")]);

    current.choose("google", approvalPurpose);
    yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(2000));
    const beforeRetirement = current.sent.filter((path) => path.endsWith("/status")).length;
    current.unmount();
    yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(5000));

    expect(current.sent.filter((path) => path.endsWith("/status"))).toHaveLength(beforeRetirement);
  })
);

it.effect("a late result from a superseded attempt is ignored after reset", () =>
  Effect.gen(function* () {
    openPopup();
    const { promise: wait, resolve: release } = Promise.withResolvers<void>();

    const current = fixture([
      pairingReply,
      startedReply("google"),
      { body: { status: "verified" }, status: 200, wait },
      connectedReply,
    ]);

    current.choose("google", approvalPurpose);
    yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(2000));
    current.reset();
    release();
    yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(2000));

    const state = current.state();
    expect(state._tag).toBe("Ready");
    expect(ProviderSignInState.$is("Ready")(state) && state.issue).toEqual(Option.none());
    expect(current.settled).toEqual([]);
  })
);

it.effect.each([
  ["login", ProviderPurpose.Account({ intent: "login" }), "/web/providers/google/start"],
  ["link", ProviderPurpose.Link(), "/web/providers/google/link-start-unused"],
] as const)("shares cancellation before the final request across purposes", ([intent, purpose]) =>
  Effect.gen(function* () {
    openPopup();
    const { promise: wait } = Promise.withResolvers<void>();

    const current = fixture([
      pairingReply,
      startedReply("google"),
      { body: { status: "pending" }, status: 200, wait },
    ]);

    current.choose("google", purpose, intent === "login" ? Option.none() : Option.some(revision));
    yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(2000));

    expect(current.payloads[0]).toMatchObject({ intent });

    current.cancel();
    yield* Effect.tryPromise(() => vi.advanceTimersByTimeAsync(1000));

    const state = current.state();
    expect(state._tag).toBe("Ready");
    expect(ProviderSignInState.$is("Ready")(state) && state.issue).toEqual(
      Option.some("cancelled" as const)
    );
  })
);
