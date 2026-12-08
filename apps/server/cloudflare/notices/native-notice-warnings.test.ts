import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Clock, Effect, Schema } from "effect";
import { expect } from "vitest";
import { Notice } from "../../src/core/notices/contract";
import { oauthResource } from "../../src/shell/oauth-agents/contract";
import { alice } from "../financial-user-store.test-fixture";
import { additionalGrant, nativeGrantWithScopes, protocolFor } from "../native-grant.test-fixture";
import { native, nativeHostedPlatform } from "../user-store.test-fixture";

const dayMs = 86_400_000;

const weekMs = 7 * dayMs;

const ToolReply = Schema.Struct({
  result: Schema.Struct({ isError: Schema.Literal(false), structuredContent: Schema.Unknown }),
});

const setup = Effect.gen(function* () {
  const grant = yield* nativeGrantWithScopes(["read", "write"], nativeHostedPlatform);
  const { runtime } = grant;

  const store = (yield* native(() =>
    runtime.getDurableObjectNamespace("USER_STORE", "core")
  )).getByName(alice.user);

  const alarm = Effect.fn(function* (instant: number) {
    const response = yield* native(() =>
      store.fetch("https://fixture.invalid/clocked-alarm?now=" + instant)
    );

    expect(response.status).toBe(204);
  });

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
      Schema.Array(Schema.Struct({ id: Schema.String, notice: Notice })),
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

  return { ...grant, alarm, listNotices, markSeen };
});

const moveTrialEnd = Effect.fn(function* (
  owner: Effect.Success<typeof setup>["owner"],
  trialEndsAt: number
) {
  yield* owner.exec(
    "UPDATE users SET trial_started_at_ms=?,trial_ends_at_ms=? WHERE id=?",
    trialEndsAt - weekMs,
    trialEndsAt,
    alice.user
  );
});

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  test.effect(
    "stages one OAuthConnection expiry warning before expiration and an agent reads its reconnect path",
    () =>
      Effect.gen(function* () {
        const { owner, connectionId, alarm, listNotices, markSeen } = yield* setup;
        const start = (yield* Clock.currentTimeMillis) - 5000;
        const expiresAt = start + 3 * dayMs + 1000;

        yield* owner.exec(
          "UPDATE oauth_connections SET expires_at_ms=? WHERE id=?",
          expiresAt,
          connectionId
        );

        yield* alarm(start);
        expect(yield* listNotices()).toEqual([]);

        yield* alarm(start + 1000);
        yield* alarm(start + 1001);

        const notices = yield* listNotices();

        expect(notices.map(({ notice }) => notice._tag)).toEqual(["OAuthConnectionExpiring"]);
        expect(notices[0]?.notice).toMatchObject({
          connectionId,
          expiresAt,
          reconnectPath: oauthResource,
        });

        yield* markSeen(notices.map(({ id }) => id));

        expect(yield* listNotices()).toEqual([]);
      })
  );

  test.effect("stages no expiry warning for revoked or already-expired OAuthConnections", () =>
    Effect.gen(function* () {
      const { runtime, owner, alarm, listNotices } = yield* setup;
      const now = yield* Clock.currentTimeMillis;
      const revoked = yield* additionalGrant(runtime);
      const expired = yield* additionalGrant(runtime);
      const reader = yield* additionalGrant(runtime);

      yield* owner.exec(
        "UPDATE oauth_connections SET expires_at_ms=?,revoked_at_ms=? WHERE id=?",
        now + 2 * dayMs,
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

      const expiredAt = grant.approved_at_ms + 1000;

      yield* owner.exec(
        "UPDATE oauth_connections SET expires_at_ms=? WHERE id=?",
        expiredAt,
        expired.connectionId
      );

      yield* alarm(expiredAt + 1000);

      expect(yield* listNotices(reader.credential.access_token)).toEqual([]);
    })
  );

  test.effect("stages one TrialPeriod-ending Notice the day before the TrialPeriod ends", () =>
    Effect.gen(function* () {
      const { owner, alarm, listNotices, markSeen } = yield* setup;
      const start = (yield* Clock.currentTimeMillis) - 5000;
      const trialEndsAt = start + dayMs + 1000;

      yield* moveTrialEnd(owner, trialEndsAt);
      yield* alarm(start);
      expect(yield* listNotices()).toEqual([]);

      yield* alarm(start + 1000);
      yield* alarm(start + 1001);

      const notices = yield* listNotices();

      expect(notices.map(({ notice }) => notice._tag)).toEqual(["TrialPeriodEnding"]);
      expect(notices[0]?.notice).toMatchObject({ trialEndsAt });

      yield* markSeen(notices.map(({ id }) => id));

      expect(yield* listNotices()).toEqual([]);
    })
  );

  test.effect(
    "stages no TrialPeriod-ending Notice for a User with an active paid Subscription",
    () =>
      Effect.gen(function* () {
        const { owner, alarm, listNotices } = yield* setup;
        const now = yield* Clock.currentTimeMillis;

        yield* moveTrialEnd(owner, now + dayMs);
        yield* owner.exec(
          "INSERT INTO subscriptions(id,user_id) VALUES ('subscription',?)",
          alice.user
        );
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

        yield* alarm(now + 1000);

        expect(yield* listNotices()).toEqual([]);
      })
  );

  test.effect("hides a revoked connection's expiry warning from the agent listing", () =>
    Effect.gen(function* () {
      const { runtime, owner, connectionId, alarm, listNotices } = yield* setup;
      const reader = yield* additionalGrant(runtime);
      const start = (yield* Clock.currentTimeMillis) - 5000;
      const expiresAt = start + 3 * dayMs + 1000;

      yield* owner.exec(
        "UPDATE oauth_connections SET expires_at_ms=? WHERE id=?",
        expiresAt,
        connectionId
      );

      yield* alarm(start + 1000);
      yield* alarm(start + 1001);

      expect((yield* listNotices()).map(({ notice }) => notice._tag)).toEqual([
        "OAuthConnectionExpiring",
      ]);

      yield* owner.exec(
        "UPDATE oauth_connections SET revoked_at_ms=? WHERE id=?",
        start + 2000,
        connectionId
      );

      expect(yield* listNotices(reader.credential.access_token)).toEqual([]);
    })
  );

  test.effect("hides the TrialPeriod-ending Notice from the listing once the User pays", () =>
    Effect.gen(function* () {
      const { owner, alarm, listNotices } = yield* setup;
      const start = (yield* Clock.currentTimeMillis) - 5000;
      const trialEndsAt = start + dayMs + 1000;

      yield* moveTrialEnd(owner, trialEndsAt);
      yield* alarm(start + 1000);
      yield* alarm(start + 1001);

      expect((yield* listNotices()).map(({ notice }) => notice._tag)).toEqual([
        "TrialPeriodEnding",
      ]);

      yield* owner.exec(
        "INSERT INTO subscriptions(id,user_id) VALUES ('subscription',?)",
        alice.user
      );
      yield* owner.exec(
        "INSERT INTO payment_sources(id,subscription_id,method,wompi_environment,wompi_source_id) VALUES ('source','subscription','card','sandbox',78001)"
      );
      yield* owner.exec(
        "INSERT INTO billing_attempts(id,subscription_id,payment_source_id,paid_starts_at_ms,paid_ends_at_ms,wompi_environment) VALUES ('settled','subscription','source',?,?,'sandbox')",
        start,
        start + 30 * dayMs
      );
      yield* owner.exec(
        "UPDATE subscriptions SET current_paid_attempt_id='settled' WHERE id='subscription'"
      );

      expect(yield* listNotices()).toEqual([]);
    })
  );
});
