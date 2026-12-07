import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Clock, Effect, Schema } from "effect";
import { UserId } from "../../../src/core/identity/contract";
import { Notice } from "../../../src/core/notices/contract";
import {
  oauthConnectionExpiryLeadMs,
  trialPeriodEndingLeadMs,
} from "../../../src/core/notices/operations";
import { OAuthConnectionId } from "../../../src/core/oauth-agents/contract";
import { oauthResource } from "../../../src/shell/oauth-agents/contract";
import { activePaidSubscriptionCondition } from "../../../src/shell/subscription/operations";
import { preserveStoreAlarm } from "../../runtime/sqlite/operations";
import { stageNotice } from "../../whatsapp/operations";

const pageSize = 50;

const notYetNoticed = ({
  userColumn,
  kind,
  naturalKey,
}: Readonly<{ userColumn: string; kind: string; naturalKey: string }>): string =>
  `NOT EXISTS(SELECT 1 FROM whatsapp_notices n WHERE n.user_id=${userColumn} AND n.kind='${kind}' AND n.natural_key=${naturalKey})`;

const unnoticedConnection = notYetNoticed({
  userColumn: "oauth_connections.user_id",
  kind: "OAuthConnectionExpiring",
  naturalKey: "oauth_connections.id",
});

const unnoticedTrial = notYetNoticed({
  userColumn: "users.id",
  kind: "TrialPeriodEnding",
  naturalKey: "CAST(users.trial_ends_at_ms AS TEXT)",
});

const DueConnections = Schema.Array(
  Schema.Struct({
    id: OAuthConnectionId,
    user_id: UserId,
    expires_at_ms: Schema.Int,
  })
);

const dueConnectionNotice = (row: (typeof DueConnections.Type)[number]): Notice =>
  Notice.cases.OAuthConnectionExpiring.make({
    connectionId: row.id,
    expiresAt: row.expires_at_ms,
    reconnectPath: oauthResource,
  });

const stageConnectionWarnings = Effect.fn(function* (now: number, storage: DurableObjectStorage) {
  const sql = yield* SqliteClient;

  const rows = yield* Schema.decodeUnknownEffect(DueConnections)(
    yield* sql`SELECT id,user_id,expires_at_ms FROM oauth_connections WHERE revoked_at_ms IS NULL AND expires_at_ms>${now} AND expires_at_ms-${oauthConnectionExpiryLeadMs}<=${now} AND ${sql.unsafe(unnoticedConnection)} ORDER BY expires_at_ms,id LIMIT ${pageSize}`
  );

  yield* Effect.forEach(
    rows,
    (row) => stageNotice(row.user_id, dueConnectionNotice(row), storage),
    { discard: true }
  );

  return rows.length;
});

const DueTrial = Schema.Array(Schema.Struct({ user_id: UserId, trial_ends_at_ms: Schema.Int }));

const trialNotice = (trialEndsAt: number): Notice =>
  Notice.cases.TrialPeriodEnding.make({ trialEndsAt });

const paysForSubscription = Effect.fn(function* (user: UserId, now: number) {
  const sql = yield* SqliteClient;
  const paying = activePaidSubscriptionCondition({ userId: user, nowEpochMs: now });

  return (yield* sql.unsafe(`SELECT 1 WHERE ${paying.sql}`, paying.params)).length === 1;
});

const stageTrialWarning = Effect.fn(function* (now: number, storage: DurableObjectStorage) {
  const sql = yield* SqliteClient;

  const rows = yield* Schema.decodeUnknownEffect(DueTrial)(
    yield* sql`SELECT id AS user_id,trial_ends_at_ms FROM users WHERE trial_ends_at_ms IS NOT NULL AND trial_ends_at_ms>${now} AND trial_ends_at_ms-${trialPeriodEndingLeadMs}<=${now} AND ${sql.unsafe(unnoticedTrial)} LIMIT 1`
  );

  const [row] = rows;

  if (row === undefined || (yield* paysForSubscription(row.user_id, now))) return 0;

  yield* stageNotice(row.user_id, trialNotice(row.trial_ends_at_ms), storage);

  return 1;
});

export const stageNoticeWarnings = Effect.fn(function* (storage: DurableObjectStorage) {
  const now = yield* Clock.currentTimeMillis;
  const connections = yield* stageConnectionWarnings(now, storage);
  const trials = yield* stageTrialWarning(now, storage);

  return { attempted: connections + trials, failed: 0 };
});

const NextConnectionWarning = Schema.Struct({ due: Schema.NullOr(Schema.Int) });

const NextTrialWarning = Schema.Struct({ user_id: UserId, due: Schema.Int });

export const repairNoticeWarningAlarm = Effect.fn(function* (
  current: number,
  storage: DurableObjectStorage
) {
  const sql = yield* SqliteClient;

  const [connection] = yield* Schema.decodeUnknownEffect(Schema.Array(NextConnectionWarning))(
    yield* sql`SELECT min(expires_at_ms-${oauthConnectionExpiryLeadMs}) AS due FROM oauth_connections
      WHERE revoked_at_ms IS NULL AND expires_at_ms>${current} AND ${sql.unsafe(unnoticedConnection)}`
  );

  const [trial] = yield* Schema.decodeUnknownEffect(Schema.Array(NextTrialWarning))(
    yield* sql`SELECT id AS user_id,trial_ends_at_ms-${trialPeriodEndingLeadMs} AS due FROM users
      WHERE trial_ends_at_ms IS NOT NULL AND trial_ends_at_ms>${current}
      AND ${sql.unsafe(unnoticedTrial)}
      LIMIT 1`
  );

  const trialDue =
    trial !== undefined && !(yield* paysForSubscription(trial.user_id, current)) ? trial.due : null;

  const dues = [connection?.due ?? null, trialDue].filter((due): due is number => due !== null);
  const due = dues.length === 0 ? null : Math.min(...dues);

  return due === null ? false : yield* preserveStoreAlarm(storage, Math.max(current, due));
});
