import { NodeFileSystem } from "@effect/platform-node";
import type { Miniflare } from "miniflare";
import { it } from "@effect/vitest";
import { Clock, DateTime, Effect, Predicate, Schedule, Schema } from "effect";
import { Hex } from "effect/encoding";
import { expect } from "vitest";
import { Notice } from "../../src/core/notices/contract";
import { oauthIssuer, oauthPaths, oauthResource } from "../../src/shell/oauth-agents/contract";
import { type InboundContent, inboundWith } from "../signed-whatsapp.test-fixture";
import {
  oauthBrowserSession,
  protocolFor,
  publicClient,
  reviewRequestId,
  tokenPair,
} from "../native-grant.test-fixture";
import { native, nativeHostedPlatform } from "../user-store.test-fixture";

const secret = "callback-fixture-secret";

const dayMs = 86_400_000;

const weekMs = 7 * dayMs;

const sessionLifetimeMs = 7776000000;

const freshSessionMs = 600000;

const idleSessionMs = 3600000;

const bearerLength = 43;

const hourMs = 3_600_000;

const bogotaOffsetHours = -5;

const deliveryOpeningHour = 9;

const deliveryClosingHour = 19;

const monthMs = 30 * dayMs;

const SentMessage = Schema.Struct({
  id: Schema.String,
  recipient: Schema.String,
  type: Schema.String,
});

const RecordedSend = Schema.Struct({
  id: Schema.String,
  body: Schema.Record(Schema.String, Schema.Json),
});

const ToolReply = Schema.Struct({
  result: Schema.Struct({ isError: Schema.Literal(false), structuredContent: Schema.Unknown }),
});

const text = (body: string): InboundContent => ({ type: "text", text: { body } });

const acepto: InboundContent = {
  type: "interactive",
  interactive: {
    type: "button_reply",
    button_reply: { id: "fidy-consent-accept", title: "Acepto" },
  },
};

const daytimeAfter = (instant: number): number => {
  let candidate = instant + hourMs;

  for (;;) {
    const hour = (((Math.floor(candidate / hourMs) + bogotaOffsetHours) % 24) + 24) % 24;

    if (hour >= deliveryOpeningHour && hour < deliveryClosingHour) return candidate;
    candidate += hourMs;
  }
};

const setup = Effect.gen(function* () {
  const create = yield* nativeHostedPlatform;
  const runtime = yield* create();

  const provider = (yield* native(() =>
    runtime.getDurableObjectNamespace("CONTROL", "hosted-provider")
  )).getByName("provider");

  const directory = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "Directory", { name: "directory-v1" })
  );

  const outbound = Effect.fn(function* (recipient: string) {
    const recorded = yield* Schema.decodeUnknownEffect(Schema.Array(RecordedSend))(
      yield* native(() =>
        provider.fetch("https://fixture.invalid/kapso").then((reply) => reply.json())
      )
    );

    const messages = yield* Effect.forEach(recorded, (sent) =>
      Schema.decodeUnknownEffect(SentMessage)({ ...sent.body, id: sent.id })
    );

    return messages.filter((message) => message.recipient === recipient);
  });

  const templates = Effect.fn(function* () {
    return yield* Schema.decodeUnknownEffect(Schema.Array(Schema.String))(
      yield* native(() =>
        provider.fetch("https://fixture.invalid/templates").then((reply) => reply.json())
      )
    );
  });

  const armAccepts = Effect.fn(function* (count: number) {
    yield* Effect.forEach(
      Array.from({ length: count }),
      () =>
        native(() => provider.fetch("https://fixture.invalid/kapso-accept")).pipe(
          Effect.filterOrFail(
            (armed) => armed.status === 204,
            () => "unarmed" as const
          )
        ),
      { discard: true }
    );
  });

  const send = Effect.fn(function* (
    caller: string,
    content: InboundContent,
    options: Partial<Parameters<typeof inboundWith>[1]> = {}
  ) {
    const response = yield* inboundWith(runtime, { caller, secret, ...options, content });
    yield* native(() => response.arrayBuffer());

    return response.status;
  });

  return { runtime, provider, directory, outbound, templates, armAccepts, send };
});

const signup = Effect.fn(function* (
  subject: Effect.Success<typeof setup>,
  caller: string,
  callerIndex: number
) {
  const { send, outbound, directory } = subject;
  const now = yield* Clock.currentTimeMillis;

  expect(yield* send(caller, text("Hola"))).toBe(200);

  const [invitation] = yield* outbound(caller).pipe(
    Effect.filterOrFail(
      (messages) => messages.length >= 1,
      () => "pending" as const
    ),
    Effect.retry({ times: 200, schedule: Schedule.spaced("50 millis") })
  );

  if (invitation === undefined) return yield* Effect.die("Missing invitation");

  expect(
    yield* send(caller, acepto, {
      reply: invitation.id,
      message: "wamid.accept-" + callerIndex,
      occurredMs: now + 2000,
    })
  ).toBe(200);

  yield* outbound(caller).pipe(
    Effect.filterOrFail(
      (messages) => messages.length >= 2,
      () => "pending" as const
    ),
    Effect.retry({ times: 200, schedule: Schedule.spaced("50 millis") })
  );

  const [route] = yield* Schema.decodeUnknownEffect(
    Schema.NonEmptyArray(Schema.Struct({ user_id: Schema.String }))
  )(
    yield* native(() =>
      directory.exec("SELECT user_id FROM whatsapp_routes WHERE bsuid=? AND established=1", caller)
    )
  );

  return { userId: route.user_id };
});

const seedSession = Effect.fn(function* (
  subject: Effect.Success<typeof setup>,
  userId: string,
  sessionIndex: number
) {
  const { runtime, directory } = subject;
  const bearer = String(sessionIndex).padStart(2, "0") + "s".repeat(bearerLength - 2);
  const session = "20000000-0000-4000-8000-" + String(sessionIndex).padStart(12, "0");
  const pairing = "21000000-0000-4000-8000-" + String(sessionIndex).padStart(12, "0");
  const now = yield* Clock.currentTimeMillis;

  const store = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "UserStore", { name: userId })
  );

  const digest = yield* native(() =>
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(bearer))
  );

  yield* native(() =>
    directory.exec(
      "INSERT INTO session_routes VALUES (?,?,?,?,?)",
      digest,
      userId,
      session,
      "route-" + session,
      now + sessionLifetimeMs
    )
  );
  yield* native(() =>
    store.exec(
      "INSERT INTO web_sessions(id,pairing_id,user_id,token_digest,created_at_ms,fresh_until_ms,idle_expires_at_ms,hard_expires_at_ms) VALUES (?,?,?,?,?,?,?,?)",
      session,
      pairing,
      userId,
      digest,
      now,
      now + freshSessionMs,
      now + idleSessionMs,
      now + sessionLifetimeMs
    )
  );

  return { user: userId, session, bearer };
});

const connect = Effect.fn(function* (
  runtime: Miniflare,
  subject: Readonly<{ user: string; session: string; bearer: string }>,
  scopes: ReadonlyArray<string> = ["read", "write"]
) {
  const { start, client_id, verifier } = yield* publicClient(runtime, scopes);
  const session = oauthBrowserSession(runtime);

  const requestId = reviewRequestId(start);
  const review = yield* session(oauthPaths.review + "?requestId=" + requestId, subject);
  expect(review.status).toBe(200);

  const { reviewedAt } = yield* Schema.decodeUnknownEffect(
    Schema.Struct({ reviewedAt: Schema.DateTimeUtcFromString })
  )(yield* native(() => review.json()));

  const choice = {
    requestId,
    scopes,
    lifetimeDays: 7,
    reviewedAt: DateTime.formatIso(reviewedAt),
    expiresAt: DateTime.formatIso(DateTime.makeUnsafe(DateTime.toEpochMillis(reviewedAt) + weekMs)),
  };

  const connected = yield* session(oauthPaths.connect, subject, { choice });
  expect(connected.status).toBe(200);

  const { callback, connectionId } = yield* Schema.decodeUnknownEffect(
    Schema.Struct({ callback: Schema.String, connectionId: Schema.String })
  )(yield* native(() => connected.json()));

  const exchange = yield* native(() =>
    runtime.dispatchFetch(oauthIssuer + oauthPaths.token, {
      method: "POST",
      headers: {
        "cf-connecting-ip": "192.0.2.75",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        client_id,
        resource: oauthResource,
        code: new URL(callback).searchParams.get("code") ?? "",
        grant_type: "authorization_code",
        redirect_uri: "https://client.example/callback",
        code_verifier: verifier,
      }).toString(),
    })
  );

  expect(exchange.status).toBe(200);

  const credential = yield* Schema.decodeUnknownEffect(tokenPair)(
    yield* native(() => exchange.json())
  );

  return { connectionId, credential, client_id };
});

const listNotices = Effect.fn(function* (runtime: Miniflare, bearer: string) {
  const response = yield* protocolFor(runtime)(bearer, "tools/call", {
    name: "notices.listNotices",
    args: {},
  });

  expect(response.status).toBe(200);

  const reply = yield* Schema.decodeUnknownEffect(ToolReply)(yield* native(() => response.json()));

  const data = yield* Schema.decodeUnknownEffect(Schema.Struct({ data: Schema.Json }))(
    reply.result.structuredContent
  );

  return yield* Schema.decodeUnknownEffect(
    Schema.Array(
      Schema.Struct({ id: Schema.String, notice: Notice, seenAt: Schema.NullOr(Schema.String) })
    )
  )(data.data);
});

const revoke = Effect.fn(function* (
  runtime: Miniflare,
  subject: Readonly<{ user: string; session: string; bearer: string }>,
  connectionId: string
) {
  const session = oauthBrowserSession(runtime);
  const revoked = yield* session(oauthPaths.revoke, subject, { connectionId });
  expect(revoked.status).toBe(200);
  yield* native(() => revoked.text());
});

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  const arrange = Effect.fn(function* (caller: string, callerIndex: number) {
    const subject = yield* setup;
    const { runtime } = subject;

    const { userId } = yield* signup(subject, caller, callerIndex);

    const owner = yield* native(() =>
      runtime.unsafeGetDurableObjectStorage("core", "UserStore", { name: userId })
    );

    const browser = yield* seedSession(subject, userId, callerIndex);

    const store = (yield* native(() =>
      runtime.getDurableObjectNamespace("USER_STORE", "core")
    )).getByName(userId);

    const advanceAndFire = Effect.fn(function* (instant: number) {
      const clocked = yield* native(() =>
        store.fetch("https://fixture.invalid/set-opportunity-clock?now=" + instant)
      );

      expect(clocked.status).toBe(204);

      const alarmed = yield* native(() =>
        store.fetch("https://fixture.invalid/clocked-alarm?now=" + instant)
      );

      expect(alarmed.status).toBe(204);
    });

    const fire = Effect.fn(function* (instant: number) {
      const alarmed = yield* native(() =>
        store.fetch("https://fixture.invalid/clocked-alarm?now=" + instant)
      );

      expect(alarmed.status).toBe(204);
    });

    const noticeTimes = Effect.fn(function* (kind: string) {
      return yield* Schema.decodeUnknownEffect(
        Schema.Array(
          Schema.Struct({
            natural_key: Schema.String,
            not_before_ms: Schema.Int,
            outcome: Schema.NullOr(Schema.String),
          })
        )
      )(
        yield* native(() =>
          owner.exec("SELECT natural_key,not_before_ms,outcome FROM notices WHERE kind=?", kind)
        )
      );
    });

    const mintAgentAccess = Effect.fn(function* (connectionId: string, mintIndex: number) {
      const bearer = String(mintIndex).padStart(2, "0") + "m".repeat(bearerLength - 2);
      const credentialId = "22000000-0000-4000-8000-" + String(mintIndex).padStart(12, "0");
      const now = yield* Clock.currentTimeMillis;

      const digest = yield* native(() =>
        crypto.subtle.digest("SHA-256", new TextEncoder().encode("oauth-access:" + bearer))
      );

      yield* native(() =>
        owner.exec(
          "INSERT INTO oauth_credentials(kind,id,user_id,connection_id,digest,issued_at_ms,expires_at_ms,scopes_json) VALUES ('access',?,?,?,?,?,?,?)",
          credentialId,
          userId,
          connectionId,
          digest,
          now,
          now + monthMs,
          '["read","write"]'
        )
      );
      yield* native(() =>
        subject.directory.exec(
          "INSERT INTO oauth_routes(kind,digest,user_id,connection_id,record_id,operation,expires_at_ms) VALUES ('access',?,?,?,?,?,?)",
          Hex.encode(new Uint8Array(digest)),
          userId,
          connectionId,
          credentialId,
          "mint-" + credentialId,
          now + monthMs
        )
      );

      return bearer;
    });

    return {
      ...subject,
      caller,
      userId,
      owner,
      browser,
      store,
      advanceAndFire,
      fire,
      noticeTimes,
      mintAgentAccess,
    };
  });

  test.effect(
    "an approved connection and a registered User surface their warnings to agents and WhatsApp exactly once as the clock reaches the due times, never when revoked first",
    () =>
      Effect.gen(function* () {
        const arranged = yield* arrange("CO.Newcomer", 1);
        const { runtime, armAccepts, templates, advanceAndFire, fire, noticeTimes } = arranged;
        const { browser } = arranged;

        const first = yield* connect(runtime, browser);
        const second = yield* connect(runtime, browser);

        yield* revoke(runtime, browser, second.connectionId);

        const agent = yield* arranged.mintAgentAccess(first.connectionId, 1);

        const expiryRows = yield* noticeTimes("OAuthConnectionExpiring");
        expect(expiryRows.map(({ natural_key }) => natural_key).sort()).toEqual(
          [first.connectionId, second.connectionId].sort()
        );

        const [trialRow] = yield* noticeTimes("TrialPeriodEnding");
        expect(trialRow).toBeDefined();

        const beforeDue = yield* listNotices(runtime, agent);
        expect(
          beforeDue.filter(
            ({ notice }) =>
              Predicate.isTagged(notice, "OAuthConnectionExpiring") ||
              Predicate.isTagged(notice, "TrialPeriodEnding")
          )
        ).toEqual([]);

        yield* fire(yield* Clock.currentTimeMillis);
        expect(yield* templates()).toEqual([]);

        yield* armAccepts(2);

        const oauthDue = Math.max(...expiryRows.map(({ not_before_ms }) => not_before_ms));
        const warningTime = daytimeAfter(oauthDue);

        yield* advanceAndFire(warningTime);

        const listed = yield* listNotices(runtime, agent);

        const expiring = listed.filter(({ notice }) =>
          Predicate.isTagged(notice, "OAuthConnectionExpiring")
        );

        expect(expiring).toHaveLength(1);
        expect(
          expiring.every(
            ({ notice }) =>
              Predicate.isTagged(notice, "OAuthConnectionExpiring") &&
              notice.connectionId === first.connectionId
          )
        ).toBe(true);

        expect(
          (yield* templates()).filter((name) => name === "fidy_oauth_connection_expiring")
        ).toHaveLength(1);

        expect(yield* noticeTimes("OAuthConnectionExpiring")).toEqual([
          expect.objectContaining({ natural_key: first.connectionId, outcome: "accepted" }),
          expect.objectContaining({ natural_key: second.connectionId, outcome: "withdrawn" }),
        ]);

        yield* fire(warningTime);
        yield* fire(warningTime + hourMs);

        expect(
          (yield* templates()).filter((name) => name === "fidy_oauth_connection_expiring")
        ).toHaveLength(1);

        if (trialRow === undefined) return yield* Effect.die("Missing trial Notice");
        const trialTime = daytimeAfter(trialRow.not_before_ms);

        yield* advanceAndFire(trialTime);

        const trialListed = yield* listNotices(runtime, agent);
        expect(
          trialListed.filter(({ notice }) => Predicate.isTagged(notice, "TrialPeriodEnding"))
        ).toHaveLength(1);

        expect(
          (yield* templates()).filter((name) => name === "fidy_trial_period_ending")
        ).toHaveLength(1);

        yield* fire(trialTime);
        yield* fire(trialTime + hourMs);

        expect(
          (yield* templates()).filter((name) => name === "fidy_trial_period_ending")
        ).toHaveLength(1);
        expect(
          (yield* templates()).filter((name) => name === "fidy_oauth_connection_expiring")
        ).toHaveLength(1);
      })
  );

  test.effect(
    "a User who pays before the trial warning is due is never sent nor listed the TrialPeriod-ending Notice",
    () =>
      Effect.gen(function* () {
        const arranged = yield* arrange("CO.Payer", 2);
        const { runtime, browser, owner, templates, advanceAndFire, noticeTimes } = arranged;

        const connection = yield* connect(runtime, arranged.browser);

        const agent = yield* arranged.mintAgentAccess(connection.connectionId, 2);

        const now = yield* Clock.currentTimeMillis;

        yield* native(() =>
          owner.exec(
            "INSERT INTO subscriptions(id,user_id) VALUES ('subscription',?)",
            browser.user
          )
        );
        yield* native(() =>
          owner.exec(
            "INSERT INTO payment_sources(id,subscription_id,method,wompi_environment,wompi_source_id) VALUES ('source','subscription','card','sandbox',78001)"
          )
        );
        yield* native(() =>
          owner.exec(
            "INSERT INTO billing_attempts(id,subscription_id,payment_source_id,paid_starts_at_ms,paid_ends_at_ms,wompi_environment) VALUES ('settled','subscription','source',?,?,'sandbox')",
            now - 1000,
            now + 30 * dayMs
          )
        );
        yield* native(() =>
          owner.exec(
            "UPDATE subscriptions SET current_paid_attempt_id='settled' WHERE id='subscription'"
          )
        );

        const [trialRow] = yield* noticeTimes("TrialPeriodEnding");
        expect(trialRow).toBeDefined();

        if (trialRow === undefined) return yield* Effect.die("Missing trial Notice");

        const trialTime = daytimeAfter(trialRow.not_before_ms);

        yield* advanceAndFire(trialTime);

        expect(
          (yield* templates()).filter((name) => name === "fidy_trial_period_ending")
        ).toHaveLength(0);

        const [settled] = yield* noticeTimes("TrialPeriodEnding");
        expect(settled?.outcome).toBe("withdrawn");

        const listed = yield* listNotices(runtime, agent);
        expect(
          listed.filter(({ notice }) => Predicate.isTagged(notice, "TrialPeriodEnding"))
        ).toHaveLength(0);
      })
  );
});
