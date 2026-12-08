import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { type SqlClient, type SqlError } from "effect/sql";
import { type Cause, Clock, DateTime, Effect, Option, type PlatformError, Schema } from "effect";
import { type IanaTimeZone } from "../../../src/core/_shared/context";
import type { DeliveryWindow } from "../../../src/core/_shared/time";
import { decideInsightDelivery, deliveryWindowOf } from "../../../src/core/insights/operations";
import { UserId } from "../../../src/core/identity/contract";
import { Notice, NoticeDecision, type NoticeOutcome } from "../../../src/core/notices/contract";
import { decideNotice, noticePolicy, retryNoticeAt } from "../../../src/core/notices/operations";
import { chargeLocalProvider } from "../../resource-admission/operations";
import {
  StoreAlarm,
  type StoreCapacity,
  type StoreCapacityUnavailable,
} from "../../runtime/sqlite/contract";
import { withStoreCapacity } from "../../runtime/sqlite/operations";
import { HostedDeliveryCorrelationToken } from "../../../src/shell/channels/whatsapp/contract";
import {
  type HostedSender,
  type TemplateSenders,
} from "../../../src/shell/channels/whatsapp/operations";
import type { NoticeChannel, NoticeChannelReach } from "../contract";
import { noticeStillWanted } from "./freshness";

const pageSize = 32;

const retentionPage = 128;

const spend = { phase: "noticeSend", units: 1 } as const;

const NoticeRow = Schema.Struct({
  id: Schema.String,
  user_id: UserId,
  notice_json: Schema.String,
  correlation: HostedDeliveryCorrelationToken,
  not_before_ms: Schema.Int,
  expires_ms: Schema.Int,
  attempts: Schema.Int,
  started_ms: Schema.NullOr(Schema.Int),
  seen_ms: Schema.NullOr(Schema.Int),
});

type NoticeRow = typeof NoticeRow.Type;

type Staged = Readonly<{ row: NoticeRow; notice: Notice }>;

const deliveryWindowAt = (
  facts: Readonly<{ now: number; expiresAt: number; timeZone: IanaTimeZone }>
): DeliveryWindow =>
  deliveryWindowOf(
    decideInsightDelivery({
      now: DateTime.makeUnsafe(facts.now),
      scheduledAt: DateTime.makeUnsafe(facts.now),
      expiresAt: DateTime.makeUnsafe(facts.expiresAt),
      timeZone: facts.timeZone,
    })
  );

const decide = (
  { row, notice }: Staged,
  facts: Readonly<{ reach: NoticeChannelReach; now: number }>
): NoticeDecision =>
  decideNotice({
    notice,
    now: facts.now,
    notBefore: row.not_before_ms,
    expiresAt: row.expires_ms,
    attempts: row.attempts,
    reachable: Option.isSome(facts.reach.contact),
    lastInboundAt: facts.reach.lastInboundAt,
    timeZone: facts.reach.timeZone,
    window: deliveryWindowAt({
      now: facts.now,
      expiresAt: row.expires_ms,
      timeZone: facts.reach.timeZone,
    }),
  });

const logRetry = (notice: Notice, reason: string, cause?: unknown): Effect.Effect<void> =>
  Effect.logWarning({
    component: "notice-delivery",
    kind: notice._tag,
    outcome: "retry",
    reason,
    cause,
  });

const settle = Effect.fn(function* ({ row, notice }: Staged, outcome: NoticeOutcome) {
  const sql = yield* SqliteClient;

  const settled =
    yield* sql`UPDATE notices SET outcome=${outcome},due_ms=NULL WHERE id=${row.id} AND outcome IS NULL RETURNING 1`;

  if (settled.length === 1) {
    yield* Effect.logInfo({ component: "notice-delivery", kind: notice._tag, outcome });
  }
});

const preserveAlarm = Effect.fn(function* (instant: number) {
  yield* (yield* StoreAlarm).preserve(instant);
});

const deferUntil = Effect.fn(function* (row: NoticeRow, until: number) {
  const sql = yield* SqliteClient;
  yield* sql`UPDATE notices SET due_ms=${until} WHERE id=${row.id} AND outcome IS NULL AND started_ms IS NULL`;
  yield* preserveAlarm(until);
});

const lease = Effect.fn(function* (staged: Staged, now: number) {
  const sql = yield* SqliteClient;
  const retry = retryNoticeAt({ now, attempts: staged.row.attempts });
  yield* sql`UPDATE notices SET due_ms=${retry},attempts=attempts+1 WHERE id=${staged.row.id} AND outcome IS NULL AND started_ms IS NULL`;
  yield* preserveAlarm(retry);
});

const seenBeforeStart = Effect.fn(function* (staged: Staged) {
  const sql = yield* SqliteClient;

  const [fresh] = yield* Schema.decodeUnknownEffect(
    Schema.Array(
      Schema.Struct({ seen_ms: Schema.NullOr(Schema.Int), started_ms: Schema.NullOr(Schema.Int) })
    )
  )(yield* sql`SELECT seen_ms,started_ms FROM notices WHERE id=${staged.row.id}`);

  return fresh === undefined || (fresh.seen_ms !== null && fresh.started_ms === null);
});

const beforeStart = (
  staged: Staged
): Effect.Effect<boolean, SqlError.SqlError | Schema.SchemaError, SqliteClient> =>
  Effect.gen(function* () {
    if (yield* seenBeforeStart(staged)) {
      yield* settle(staged, "withdrawn");

      return false;
    }

    const now = yield* Clock.currentTimeMillis;

    if (
      !(yield* noticeStillWanted(staged.row.user_id, noticePolicy(staged.notice).wantedWhile, now))
    ) {
      yield* settle(staged, "withdrawn");

      return false;
    }

    if (!(yield* chargeLocalProvider(spend, "user", now))) {
      yield* logRetry(staged.notice, "user_spend_unavailable");

      return false;
    }

    const sql = yield* SqliteClient;

    const started =
      yield* sql`UPDATE notices SET started_ms=${now} WHERE id=${staged.row.id} AND started_ms IS NULL AND outcome IS NULL RETURNING 1`;

    return started.length === 1;
  });

type WiredChannel = NoticeChannel<
  PlatformError.PlatformError | StoreCapacityUnavailable | Cause.UnknownError,
  HostedSender | TemplateSenders | SqlClient.SqlClient | StoreCapacity
>;

const prepare = Effect.fn(function* (row: NoticeRow, channel: WiredChannel) {
  const notice = yield* Schema.decodeEffect(Schema.fromJsonString(Notice))(row.notice_json);
  const staged: Staged = { row, notice };

  if (row.started_ms !== null) {
    yield* settle(staged, "ambiguous");

    return Option.none<Readonly<{ staged: Staged; reach: NoticeChannelReach }>>();
  }

  if (yield* seenBeforeStart(staged)) {
    yield* settle(staged, "withdrawn");

    return Option.none();
  }

  const found = yield* channel.reach(row.user_id);

  if (Option.isNone(found) || found.value.erasing) {
    yield* settle(staged, "withdrawn");

    return Option.none();
  }

  const reach = found.value;
  const now = yield* Clock.currentTimeMillis;

  return yield* NoticeDecision.$match(decide(staged, { reach, now }), {
    Drop: ({ outcome }) => Effect.as(settle(staged, outcome), Option.none()),
    Defer: ({ until }) => Effect.as(deferUntil(row, until), Option.none()),
    Send: () => Effect.succeedSome({ staged, reach }),
  });
});

const deliverOne = Effect.fn(function* (row: NoticeRow, channel: WiredChannel) {
  const ready = yield* withStoreCapacity("required")(prepare(row, channel));

  if (Option.isNone(ready)) return;
  const { staged, reach } = ready.value;

  if (Option.isNone(reach.contact)) return;
  yield* withStoreCapacity("required")(lease(staged, yield* Clock.currentTimeMillis));

  const sent = yield* channel.sendOnce({
    user: row.user_id,
    operationId: row.id,
    correlation: row.correlation,
    deadline: row.expires_ms,
    contact: reach.contact.value,
    message: noticePolicy(staged.notice).message,
    beforeStart: beforeStart(staged),
  });

  if (sent === "withheld" || sent === "unavailable") return;

  if (sent === "refused") {
    yield* withStoreCapacity("required")(settle(staged, "withdrawn"));

    return;
  }

  yield* withStoreCapacity("required")(
    Effect.gen(function* () {
      yield* settle(staged, sent);

      if (sent === "accepted") {
        const sql = yield* SqliteClient;
        const sentAt = yield* Clock.currentTimeMillis;
        yield* sql`UPDATE notices SET seen_ms=${sentAt} WHERE id=${staged.row.id} AND seen_ms IS NULL`;
      }
    })
  );
});

const DueRows = Schema.Array(NoticeRow);

export const deliverNotices = Effect.fn(function* (channel: WiredChannel) {
  const sql = yield* SqliteClient;
  const now = yield* Clock.currentTimeMillis;

  const rows = yield* Schema.decodeUnknownEffect(DueRows)(
    yield* sql`SELECT id,user_id,notice_json,correlation,not_before_ms,expires_ms,attempts,started_ms,seen_ms FROM notices WHERE outcome IS NULL AND due_ms<=${now} ORDER BY staged_ms,id LIMIT ${pageSize}`
  );

  const failures = yield* Effect.forEach(rows, (row) =>
    deliverOne(row, channel).pipe(
      Effect.as(0),
      Effect.catchCause((cause) =>
        Effect.logWarning({
          component: "notice-delivery",
          outcome: "retry",
          reason: "unavailable",
          cause,
        }).pipe(Effect.as(1))
      )
    )
  );

  yield* withStoreCapacity("required")(
    sql`DELETE FROM notices WHERE rowid IN(SELECT rowid FROM notices WHERE outcome IS NOT NULL AND retain_until_ms<=${now} ORDER BY retain_until_ms LIMIT ${retentionPage})`
  );
  yield* repairNoticeAlarm(now);

  return { attempted: rows.length, failed: failures.reduce((sum, failed) => sum + failed, 0) };
});

const NextDue = Schema.Struct({ due: Schema.NullOr(Schema.Int) });

export const repairNoticeAlarm = Effect.fn(function* (current: number) {
  const sql = yield* SqliteClient;

  const [next] =
    yield* sql`SELECT min(at) AS due FROM (SELECT min(due_ms) AS at FROM notices WHERE outcome IS NULL UNION ALL SELECT min(retain_until_ms) FROM notices WHERE outcome IS NOT NULL)`;

  const { due } = yield* Schema.decodeUnknownEffect(NextDue)(next);

  return due === null ? false : yield* (yield* StoreAlarm).preserve(Math.max(current, due));
});
