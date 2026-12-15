import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Clock, Effect, Predicate, Schema } from "effect";
import { expect } from "vitest";
import { Notice } from "./model.pure";
import { oauthResource } from "~/oauth-agents/declarations";
import { alice } from "~/test-support/financial-user-store.test-fixture";
import {
  additionalGrant,
  nativeGrantWithScopes,
  protocolFor,
} from "~/test-support/native-grant.test-fixture";
import { native, nativeHostedPlatform } from "~/test-support/user-store.test-fixture";
import { stageTrialPeriodEnding } from "~/test-support/notices.test-fixture";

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

  const advanceClock = Effect.fn(function* (instant: number) {
    yield* grant.owner.exec(
      "UPDATE oauth_credentials SET expires_at_ms=? WHERE user_id=? AND kind='access'",
      instant + 3_600_000,
      alice.user
    );

    const store = (yield* native(() =>
      runtime.getDurableObjectNamespace("USER_STORE", "core")
    )).getByName(alice.user);

    const clocked = yield* native(() =>
      store.fetch("https://fixture.invalid/set-opportunity-clock?now=" + instant)
    );

    expect(clocked.status).toBe(204);
  });

  return { ...grant, listNotices, markSeen, advanceClock };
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
  yield* owner.exec(
    "UPDATE users SET trial_started_at_ms=?,trial_ends_at_ms=? WHERE id=?",
    trialEndsAt - weekMs,
    trialEndsAt,
    alice.user
  );
  yield* stageTrialPeriodEnding(owner.local, alice.user, trialEndsAt);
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
        const { owner, connectionId, listNotices, markSeen, advanceClock } = yield* setup;
        const expiresAt = yield* expiresAtOf(owner, connectionId);

        expect(
          (yield* listNotices()).filter(({ notice }) =>
            Predicate.isTagged(notice, "OAuthConnectionExpiring")
          )
        ).toEqual([]);

        yield* advanceClock(expiresAt - 3 * dayMs + 1);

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
      const { runtime, owner, listNotices, advanceClock } = yield* setup;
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

      yield* advanceClock(now + 4 * dayMs + 60_000);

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
      const { owner, listNotices, markSeen, advanceClock } = yield* setup;
      const trialEndsAt = (yield* Clock.currentTimeMillis) + weekMs;

      yield* arrangeTrial(owner, trialEndsAt);

      expect(
        (yield* listNotices()).filter(({ notice }) =>
          Predicate.isTagged(notice, "TrialPeriodEnding")
        )
      ).toEqual([]);

      yield* advanceClock(trialEndsAt - dayMs + 1000);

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
        const { owner, listNotices, advanceClock } = yield* setup;
        const now = yield* Clock.currentTimeMillis;

        const trialEndsAt = now + weekMs;

        yield* arrangeTrial(owner, trialEndsAt);
        yield* paySubscription(owner, now);
        yield* advanceClock(trialEndsAt - dayMs + 1000);

        expect(
          (yield* listNotices()).filter(({ notice }) =>
            Predicate.isTagged(notice, "TrialPeriodEnding")
          )
        ).toEqual([]);
      })
  );

  test.effect("hides a revoked connection's expiry warning from the agent listing", () =>
    Effect.gen(function* () {
      const { runtime, owner, connectionId, listNotices, advanceClock } = yield* setup;
      const now = yield* Clock.currentTimeMillis;
      const reader = yield* additionalGrant(runtime);

      yield* advanceClock(now + 4 * dayMs + 60_000);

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
      const { owner, listNotices, advanceClock } = yield* setup;

      const trialEndsAt = (yield* Clock.currentTimeMillis) + weekMs;

      yield* arrangeTrial(owner, trialEndsAt);
      yield* advanceClock(trialEndsAt - dayMs + 1000);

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
