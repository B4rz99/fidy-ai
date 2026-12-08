import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Clock, Effect, Predicate, Schema } from "effect";
import { expect } from "vitest";
import { Notice } from "../../src/core/notices/contract";
import { oauthResource } from "../../src/shell/oauth-agents/contract";
import { alice } from "../financial-user-store.test-fixture";
import { additionalGrant, nativeGrantWithScopes, protocolFor } from "../native-grant.test-fixture";
import { native, nativeHostedPlatform } from "../user-store.test-fixture";

const dayMs = 86_400_000;

const ToolReply = Schema.Struct({
  result: Schema.Struct({ isError: Schema.Literal(false), structuredContent: Schema.Unknown }),
});

const setup = Effect.gen(function* () {
  const grant = yield* nativeGrantWithScopes(["read", "write"], nativeHostedPlatform);
  const { runtime } = grant;

  const listNotices = Effect.fn(function* (bearer: string = grant.credential.access_token) {
    const response = yield* protocolFor(runtime)(bearer, "tools/call", {
      name: "notices.listNotices",
      args: {},
    });

    expect(response.status).toBe(200);

    const reply = yield* Schema.decodeUnknownEffect(ToolReply)(
      yield* native(() => response.json())
    );

    const data = yield* Schema.decodeUnknownEffect(Schema.Struct({ data: Schema.Json }))(
      reply.result.structuredContent
    );

    return yield* Schema.decodeUnknownEffect(
      Schema.Array(
        Schema.Struct({ id: Schema.String, notice: Notice, seenAt: Schema.NullOr(Schema.String) })
      ),
      { errors: "all" }
    )(data.data);
  });

  const markSeen = Effect.fn(function* (
    ids: ReadonlyArray<string>,
    bearer: string = grant.credential.access_token
  ) {
    if (ids.length === 0) return;

    const response = yield* protocolFor(runtime)(bearer, "tools/call", {
      name: "notices.markNoticesSeen",
      args: { payload: { ids } },
    });

    expect(response.status).toBe(200);
    yield* native(() => response.text());
  });

  const makeDue = Effect.fn(function* (kind: string, connectionId?: string) {
    const now = yield* Clock.currentTimeMillis;

    if (connectionId === undefined) {
      yield* grant.owner.exec(
        "UPDATE notices SET not_before_ms=?,due_ms=? WHERE user_id=? AND kind=?",
        now - 1,
        now - 1,
        alice.user,
        kind
      );
    } else {
      yield* grant.owner.exec(
        "UPDATE notices SET not_before_ms=?,due_ms=? WHERE user_id=? AND kind=? AND natural_key=?",
        now - 1,
        now - 1,
        alice.user,
        kind,
        connectionId
      );
    }
  });

  return { ...grant, listNotices, markSeen, makeDue };
});

const expiresAtOf = Effect.fn(function* (
  owner: Effect.Success<typeof setup>["owner"],
  connectionId: string
) {
  const [row] = yield* Schema.decodeUnknownEffect(
    Schema.NonEmptyArray(Schema.Struct({ expires_at_ms: Schema.Int }))
  )(yield* owner.exec("SELECT expires_at_ms FROM oauth_connections WHERE id=?", connectionId));

  return row.expires_at_ms;
});

const weekMs = 7 * dayMs;

const arrangeTrial = Effect.fn(function* (
  owner: Effect.Success<typeof setup>["owner"],
  trialEndsAt: number
) {
  const now = yield* Clock.currentTimeMillis;

  yield* owner.exec(
    "UPDATE users SET trial_started_at_ms=?,trial_ends_at_ms=? WHERE id=?",
    trialEndsAt - weekMs,
    trialEndsAt,
    alice.user
  );
  yield* owner.exec(
    "INSERT INTO notices(id,user_id,kind,natural_key,notice_json,correlation,staged_ms,not_before_ms,expires_ms,retain_until_ms,due_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    "10000000-0000-4000-8000-0000000000e1",
    alice.user,
    "TrialPeriodEnding",
    String(trialEndsAt),
    '{"_tag":"TrialPeriodEnding","trialEndsAt":' + String(trialEndsAt) + "}",
    "10000000-0000-4000-8000-0000000000e2",
    now,
    trialEndsAt - dayMs,
    trialEndsAt,
    trialEndsAt,
    trialEndsAt - dayMs
  );
});

const paySubscription = Effect.fn(function* (
  owner: Effect.Success<typeof setup>["owner"],
  now: number
) {
  yield* owner.exec("INSERT INTO subscriptions(id,user_id) VALUES ('subscription',?)", alice.user);
  yield* owner.exec(
    "INSERT INTO payment_sources(id,subscription_id,method,wompi_environment,wompi_source_id) VALUES ('source','subscription','card','sandbox',78001)"
  );
  yield* owner.exec(
    "INSERT INTO billing_attempts(id,subscription_id,payment_source_id,paid_starts_at_ms,paid_ends_at_ms,wompi_environment) VALUES ('settled','subscription','source',?,?,'sandbox')",
    now - 1000,
    now + 30 * dayMs
  );
  yield* owner.exec(
    "UPDATE subscriptions SET current_paid_attempt_id='settled' WHERE id='subscription'"
  );
});

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  test.effect(
    "a granted OAuthConnection stages its expiry warning as a fact the agent reads when due",
    () =>
      Effect.gen(function* () {
        const { owner, connectionId, listNotices, markSeen, makeDue } = yield* setup;
        const expiresAt = yield* expiresAtOf(owner, connectionId);

        expect(
          (yield* listNotices()).filter(({ notice }) =>
            Predicate.isTagged(notice, "OAuthConnectionExpiring")
          )
        ).toEqual([]);

        yield* makeDue("OAuthConnectionExpiring");

        const notices = (yield* listNotices()).filter(({ notice }) =>
          Predicate.isTagged(notice, "OAuthConnectionExpiring")
        );

        expect(notices).toHaveLength(1);
        expect(notices[0]?.notice).toMatchObject({
          connectionId,
          expiresAt,
          reconnectPath: oauthResource,
        });
        expect(notices[0]?.seenAt).toBeNull();

        yield* markSeen(notices.map(({ id }) => id));

        const seen = (yield* listNotices()).filter(({ notice }) =>
          Predicate.isTagged(notice, "OAuthConnectionExpiring")
        );

        expect(seen).toHaveLength(1);
        expect(seen[0]?.seenAt).not.toBeNull();
      })
  );

  test.effect("revoked or already-expired OAuthConnections never surface an expiry warning", () =>
    Effect.gen(function* () {
      const { runtime, owner, listNotices, makeDue } = yield* setup;
      const now = yield* Clock.currentTimeMillis;
      const revoked = yield* additionalGrant(runtime);
      const expired = yield* additionalGrant(runtime);
      const reader = yield* additionalGrant(runtime);

      yield* owner.exec(
        "UPDATE oauth_connections SET revoked_at_ms=? WHERE id=?",
        now,
        revoked.connectionId
      );

      const [grant] = yield* Schema.decodeUnknownEffect(
        Schema.NonEmptyArray(Schema.Struct({ approved_at_ms: Schema.Int }))
      )(
        yield* owner.exec(
          "SELECT approved_at_ms FROM oauth_connections WHERE id=?",
          expired.connectionId
        )
      );

      yield* owner.exec(
        "UPDATE oauth_connections SET expires_at_ms=? WHERE id=?",
        grant.approved_at_ms + 1,
        expired.connectionId
      );

      yield* makeDue("OAuthConnectionExpiring");

      const surfaced = (yield* listNotices(reader.credential.access_token)).filter(({ notice }) =>
        Predicate.isTagged(notice, "OAuthConnectionExpiring")
      );

      expect(
        surfaced.some(
          ({ notice }) =>
            Predicate.isTagged(notice, "OAuthConnectionExpiring") &&
            (notice.connectionId === revoked.connectionId ||
              notice.connectionId === expired.connectionId)
        )
      ).toBe(false);
    })
  );

  test.effect("a registered User stages the TrialPeriod-ending Notice read when due", () =>
    Effect.gen(function* () {
      const { owner, listNotices, markSeen, makeDue } = yield* setup;
      const trialEndsAt = (yield* Clock.currentTimeMillis) + weekMs;

      yield* arrangeTrial(owner, trialEndsAt);

      expect(
        (yield* listNotices()).filter(({ notice }) =>
          Predicate.isTagged(notice, "TrialPeriodEnding")
        )
      ).toEqual([]);

      yield* makeDue("TrialPeriodEnding");

      const notices = (yield* listNotices()).filter(({ notice }) =>
        Predicate.isTagged(notice, "TrialPeriodEnding")
      );

      expect(notices).toHaveLength(1);
      expect(notices[0]?.notice).toMatchObject({ trialEndsAt });

      yield* markSeen(notices.map(({ id }) => id));

      const seen = (yield* listNotices()).filter(({ notice }) =>
        Predicate.isTagged(notice, "TrialPeriodEnding")
      );

      expect(seen).toHaveLength(1);
      expect(seen[0]?.seenAt).not.toBeNull();
    })
  );

  test.effect(
    "a User with an active paid Subscription never surfaces the TrialPeriod-ending Notice",
    () =>
      Effect.gen(function* () {
        const { owner, listNotices, makeDue } = yield* setup;
        const now = yield* Clock.currentTimeMillis;

        yield* arrangeTrial(owner, now + weekMs);
        yield* paySubscription(owner, now);
        yield* makeDue("TrialPeriodEnding");

        expect(
          (yield* listNotices()).filter(({ notice }) =>
            Predicate.isTagged(notice, "TrialPeriodEnding")
          )
        ).toEqual([]);
      })
  );

  test.effect("hides a revoked connection's expiry warning from the agent listing", () =>
    Effect.gen(function* () {
      const { runtime, owner, connectionId, listNotices, makeDue } = yield* setup;
      const reader = yield* additionalGrant(runtime);

      yield* makeDue("OAuthConnectionExpiring");

      expect(
        (yield* listNotices()).some(
          ({ notice }) =>
            Predicate.isTagged(notice, "OAuthConnectionExpiring") &&
            notice.connectionId === connectionId
        )
      ).toBe(true);

      yield* owner.exec(
        "UPDATE oauth_connections SET revoked_at_ms=? WHERE id=?",
        yield* Clock.currentTimeMillis,
        connectionId
      );

      expect(
        (yield* listNotices(reader.credential.access_token)).some(
          ({ notice }) =>
            Predicate.isTagged(notice, "OAuthConnectionExpiring") &&
            notice.connectionId === connectionId
        )
      ).toBe(false);
    })
  );

  test.effect("hides the TrialPeriod-ending Notice from the listing once the User pays", () =>
    Effect.gen(function* () {
      const { owner, listNotices, makeDue } = yield* setup;

      yield* arrangeTrial(owner, (yield* Clock.currentTimeMillis) + weekMs);
      yield* makeDue("TrialPeriodEnding");

      expect(
        (yield* listNotices()).some(({ notice }) => Predicate.isTagged(notice, "TrialPeriodEnding"))
      ).toBe(true);

      yield* paySubscription(owner, yield* Clock.currentTimeMillis);

      expect(
        (yield* listNotices()).some(({ notice }) => Predicate.isTagged(notice, "TrialPeriodEnding"))
      ).toBe(false);
    })
  );
});
