import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Clock, DateTime, Effect, Schema } from "effect";
import type { UserId } from "../../../src/core/identity/contract";
import { Notice, type NoticeAdmission, NoticeId } from "../../../src/core/notices/contract";
import {
  decideNoticeAdmission,
  noticePolicy,
  scheduleNotice,
} from "../../../src/core/notices/operations";
import { preserveStoreAlarm } from "../../runtime/sqlite/operations";
import { newId } from "../../secret-material/operations";
import { noticeStillWanted } from "./notice-freshness";

const StagedTimes = Schema.Array(Schema.Struct({ staged_ms: Schema.Int }));

const admission = Effect.fn(function* (user: UserId, notice: Notice, now: number) {
  const sql = yield* SqliteClient;
  const { naturalKey } = scheduleNotice({ notice, stagedAt: now });

  const [repeated] =
    yield* sql`SELECT 1 FROM whatsapp_notices WHERE user_id=${user} AND kind=${notice._tag} AND natural_key=${naturalKey}`;

  const staged = yield* Schema.decodeUnknownEffect(StagedTimes)(
    yield* sql`SELECT staged_ms FROM whatsapp_notices WHERE user_id=${user} AND kind=${notice._tag}`
  );

  return decideNoticeAdmission({
    notice,
    now,
    repeated: repeated !== undefined,
    staged: staged.map((row) => row.staged_ms),
  });
});

const AgentNoticeRow = Schema.Struct({
  id: NoticeId,
  notice_json: Schema.String,
  staged_ms: Schema.Int,
});

const agentNoticeCondition =
  "user_id=? AND seen_ms IS NULL AND agent_visible=1 AND not_before_ms<=? AND retain_until_ms>?";

export const readAgentNotices = Effect.fn(function* ({
  user,
  current,
  limit,
}: Readonly<{ user: UserId; current: number; limit: number }>) {
  const sql = yield* SqliteClient;

  const rows = yield* Schema.decodeUnknownEffect(Schema.Array(AgentNoticeRow))(
    yield* sql.unsafe(
      `SELECT id,notice_json,staged_ms FROM whatsapp_notices WHERE ${agentNoticeCondition} ORDER BY staged_ms DESC,id DESC`,
      [user, current, current]
    )
  );

  const decoded = yield* Effect.forEach(rows, (row) =>
    Schema.decodeEffect(Schema.fromJsonString(Notice))(row.notice_json).pipe(
      Effect.map((notice) => ({
        id: row.id,
        notice,
        stagedAt: DateTime.makeUnsafe(row.staged_ms),
      }))
    )
  );

  const notices = yield* Effect.filter(decoded, (row) =>
    noticeStillWanted(user, noticePolicy(row.notice).wantedWhile, current)
  );

  return { unread: notices.length, notices: notices.slice(0, limit) };
});

export const admitNotice = Effect.fn(function* (user: UserId, notice: Notice) {
  return yield* admission(user, notice, yield* Clock.currentTimeMillis);
});

export const stageNotice = Effect.fn(function* (
  user: UserId,
  notice: Notice,
  storage: DurableObjectStorage
) {
  const sql = yield* SqliteClient;

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const decided = yield* admission(user, notice, now);

      if (decided !== "staged") return decided;
      const schedule = scheduleNotice({ notice, stagedAt: now });
      const due = Math.max(now, schedule.notBefore);
      const encoded = yield* Schema.encodeEffect(Schema.fromJsonString(Notice))(notice);

      const inserted =
        yield* sql`INSERT INTO whatsapp_notices(id,user_id,kind,natural_key,notice_json,correlation,staged_ms,not_before_ms,expires_ms,retain_until_ms,due_ms,agent_visible)
        VALUES(${newId()},${user},${notice._tag},${schedule.naturalKey},${encoded},${newId()},${now},${schedule.notBefore},${schedule.expiresAt},${schedule.retainUntil},${due},${noticePolicy(notice).agentVisible ? 1 : 0})
        ON CONFLICT DO NOTHING RETURNING 1`;

      if (inserted.length !== 1) return "repeated" satisfies NoticeAdmission;
      yield* preserveStoreAlarm(storage, due);

      return "staged" satisfies NoticeAdmission;
    })
  );
});

export const markNoticesSeen = Effect.fn(function* (user: UserId, ids: ReadonlyArray<NoticeId>) {
  const sql = yield* SqliteClient;
  const now = yield* Clock.currentTimeMillis;

  const counts = yield* Effect.forEach(
    ids,
    (id) =>
      sql`UPDATE whatsapp_notices SET seen_ms=${now} WHERE id=${id} AND user_id=${user} AND seen_ms IS NULL RETURNING 1`.pipe(
        Effect.map((rows) => rows.length)
      ),
    { concurrency: 1 }
  );

  return counts.reduce((total, count) => total + count, 0);
});
