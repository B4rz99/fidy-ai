import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Array as Arr, Clock, Effect, Option, Schema } from "effect";
import { UserId } from "../../../src/core/identity/contract";
import { Notice } from "../../../src/core/notices/contract";
import {
  oauthConnectionExpiryLeadMs,
  trialPeriodEndingLeadMs,
} from "../../../src/core/notices/operations";
import { type OAuthConnectionId } from "../../../src/core/oauth-agents/contract";
import { oauthResource } from "../../../src/shell/oauth-agents/contract";
import { trialPeriodUnpaidQuery } from "../../../src/shell/subscription/operations";
import {
  readExpiringOAuthConnections,
  readLiveOAuthConnections,
} from "../../oauth-agents/operations";
import { preserveStoreAlarm } from "../../runtime/sqlite/operations";
import { admitNotice, stageNotice } from "../../whatsapp/operations";

const pageSize = 50;

const dueConnectionNotice = (row: {
  readonly id: OAuthConnectionId;
  readonly expires_at_ms: number;
}): Notice =>
  Notice.cases.OAuthConnectionExpiring.make({
    connectionId: row.id,
    expiresAt: row.expires_at_ms,
    reconnectPath: oauthResource,
  });

const stageConnectionWarnings = Effect.fn(function* (now: number, storage: DurableObjectStorage) {
  const rows = yield* readExpiringOAuthConnections({
    now,
    leadMs: oauthConnectionExpiryLeadMs,
    limit: pageSize,
  });

  yield* Effect.forEach(
    rows,
    (row) => stageNotice(row.user_id, dueConnectionNotice(row), storage),
    { discard: true }
  );

  return rows.length;
});

const DueTrial = Schema.Struct({ user_id: UserId, trial_ends_at_ms: Schema.Int });

const trialNotice = (trialEndsAt: number): Notice =>
  Notice.cases.TrialPeriodEnding.make({ trialEndsAt });

const dueTrials = Effect.fn(function* (now: number) {
  const sql = yield* SqliteClient;

  return yield* Schema.decodeUnknownEffect(Schema.Array(DueTrial))(
    yield* sql`SELECT id AS user_id,trial_ends_at_ms FROM users WHERE trial_ends_at_ms IS NOT NULL AND trial_ends_at_ms>${now} AND trial_ends_at_ms-${trialPeriodEndingLeadMs}<=${now} ORDER BY trial_ends_at_ms LIMIT ${pageSize}`
  );
});

const futureTrials = Effect.fn(function* (now: number) {
  const sql = yield* SqliteClient;

  return yield* Schema.decodeUnknownEffect(Schema.Array(DueTrial))(
    yield* sql`SELECT id AS user_id,trial_ends_at_ms FROM users WHERE trial_ends_at_ms IS NOT NULL AND trial_ends_at_ms>${now} ORDER BY trial_ends_at_ms LIMIT ${pageSize}`
  );
});

const trialUnpaid = Effect.fn(function* (user: UserId, trialEndsAt: number, now: number) {
  const sql = yield* SqliteClient;
  const query = trialPeriodUnpaidQuery({ userId: user, trialEndsAt, nowEpochMs: now });

  return (yield* sql.unsafe(query.sql, query.params)).length === 1;
});

const stageTrialWarning = Effect.fn(function* (now: number, storage: DurableObjectStorage) {
  const rows = yield* dueTrials(now);

  const candidates = yield* Effect.forEach(
    rows,
    (row) =>
      Effect.gen(function* () {
        if (!(yield* trialUnpaid(row.user_id, row.trial_ends_at_ms, now))) return [];

        if ((yield* admitNotice(row.user_id, trialNotice(row.trial_ends_at_ms))) !== "staged") {
          return [];
        }

        return [row];
      }),
    { concurrency: 1 }
  );

  const row = Arr.head(candidates.flat());

  if (Option.isNone(row)) return 0;

  yield* stageNotice(row.value.user_id, trialNotice(row.value.trial_ends_at_ms), storage);

  return 1;
});

export const stageNoticeWarnings = Effect.fn(function* (storage: DurableObjectStorage) {
  const now = yield* Clock.currentTimeMillis;
  const connections = yield* stageConnectionWarnings(now, storage);
  const trials = yield* stageTrialWarning(now, storage);

  return { attempted: connections + trials, failed: 0 };
});

export const repairNoticeWarningAlarm = Effect.fn(function* (
  current: number,
  storage: DurableObjectStorage
) {
  const connections = yield* readLiveOAuthConnections({ now: current, limit: pageSize });

  const connectionDues = yield* Effect.forEach(
    connections,
    (row) =>
      Effect.map(admitNotice(row.user_id, dueConnectionNotice(row)), (admission) =>
        admission === "staged" ? [row.expires_at_ms - oauthConnectionExpiryLeadMs] : []
      ),
    { concurrency: 1 }
  );

  const connectionDue = Arr.head(connectionDues.flat());

  const trials = yield* futureTrials(current);

  const trialDues = yield* Effect.forEach(
    trials,
    (row) =>
      Effect.gen(function* () {
        if (!(yield* trialUnpaid(row.user_id, row.trial_ends_at_ms, current))) return [];

        if ((yield* admitNotice(row.user_id, trialNotice(row.trial_ends_at_ms))) !== "staged") {
          return [];
        }

        return [row.trial_ends_at_ms - trialPeriodEndingLeadMs];
      }),
    { concurrency: 1 }
  );

  const trialDue = Arr.head(trialDues.flat());

  const dues = [...Option.toArray(connectionDue), ...Option.toArray(trialDue)];
  const due = Arr.head(dues.sort((left, right) => left - right));

  return Option.isNone(due)
    ? false
    : yield* preserveStoreAlarm(storage, Math.max(current, due.value));
});
