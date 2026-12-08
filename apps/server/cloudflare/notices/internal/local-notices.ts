import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Clock, DateTime, Effect, Option, Schema } from "effect";
import type { UserId } from "../../../src/core/identity/contract";
import { Notice, NoticeId } from "../../../src/core/notices/contract";
import { AgentNotice, MarkSeenOutcome } from "../../../src/shell/notices/contract";
import {
  type SuggestedOperationCaller,
  checkpointSuggestedOperations,
  suggestOperation,
} from "../../../src/shell/canonical-operations/operations";
import type { LocalMutationResult } from "../../canonical-admission/contract";
import { NextStep } from "../../../src/shell/public-http/contract";
import { noticeWantedCondition } from "./freshness";

const pageSize = 50;

const nextOperationsLimit = 3;

const listNoticesOperation = "notices.listNotices";

const NoticeRow = Schema.Struct({
  id: NoticeId,
  notice_json: Schema.String,
  staged_ms: Schema.Int,
  seen_ms: Schema.NullOr(Schema.Int),
});

const listingRows = Effect.fn(function* (user: UserId, current: number) {
  const sql = yield* SqliteClient;

  const wanted = noticeWantedCondition({ user, now: current });

  const rows = yield* Schema.decodeUnknownEffect(Schema.Array(NoticeRow))(
    yield* sql.unsafe(
      `SELECT n.id,n.notice_json,n.staged_ms,n.seen_ms FROM notices n WHERE n.user_id=? AND n.agent_visible=1 AND n.not_before_ms<=? AND n.retain_until_ms>? AND ${wanted.sql} ORDER BY n.staged_ms DESC,n.id DESC LIMIT ${pageSize}`,
      [user, current, current, ...wanted.params]
    )
  );

  return yield* Effect.forEach(rows, (row) =>
    Schema.decodeEffect(Schema.fromJsonString(Notice))(row.notice_json).pipe(
      Effect.map((notice) => ({
        id: row.id,
        notice,
        stagedAt: DateTime.makeUnsafe(row.staged_ms),
        seenAt: Option.fromNullOr(row.seen_ms).pipe(Option.map(DateTime.makeUnsafe)),
      }))
    )
  );
});

const unreadExists = Effect.fnUntraced(function* (user: UserId, current: number) {
  const sql = yield* SqliteClient;
  const wanted = noticeWantedCondition({ user, now: current });

  return (
    (yield* sql.unsafe(
      `SELECT 1 WHERE EXISTS(SELECT 1 FROM notices n WHERE n.user_id=? AND n.seen_ms IS NULL AND n.agent_visible=1 AND n.not_before_ms<=? AND n.retain_until_ms>? AND ${wanted.sql})`,
      [user, current, current, ...wanted.params]
    )).length === 1
  );
});

export const readLocalNotices = Effect.fn(function* (user: UserId) {
  const notices = yield* listingRows(user, yield* Clock.currentTimeMillis);

  return {
    status: 200,
    outcome: "success" as const,
    body: {
      data: yield* Schema.encodeEffect(Schema.toCodecJson(Schema.Array(AgentNotice)))(notices),
      next: [],
    },
  } satisfies LocalMutationResult;
});

const BodyWithNext = Schema.Struct({ data: Schema.Json, next: Schema.Array(Schema.Json) });

const decodeBody = Schema.decodeUnknownOption(BodyWithNext);

const encodeStep = Schema.encodeSync(Schema.toCodecJson(NextStep));

const suggestsNotices = Schema.is(Schema.Struct({ tool: Schema.Literal(listNoticesOperation) }));

const asJson = Schema.decodeUnknownSync(Schema.Json);

export const unreadNoticesNext = Effect.fn(function* (options: {
  readonly operation: string;
  readonly user: UserId;
  readonly body: Schema.Json;
  readonly caller: SuggestedOperationCaller;
}) {
  const { operation, user, body, caller } = options;

  if (operation === listNoticesOperation) return body;
  const decoded = decodeBody(body);

  if (Option.isNone(decoded)) return body;

  if (!(yield* unreadExists(user, yield* Clock.currentTimeMillis))) return body;

  if (decoded.value.next.some((entry) => suggestsNotices(entry))) return body;

  const suggestions = checkpointSuggestedOperations({
    candidates: [
      suggestOperation({
        tool: listNoticesOperation,
        hint: "Read the unread Notices to learn what Fidy has to tell the User.",
      }),
    ],
    caller,
  });

  if (suggestions.length === 0) return body;

  return asJson({
    data: decoded.value.data,
    next: [...suggestions.map((suggestion) => encodeStep(suggestion)), ...decoded.value.next].slice(
      0,
      nextOperationsLimit
    ),
  });
});

export const markLocalNoticesSeen = Effect.fn(function* (
  user: UserId,
  ids: ReadonlyArray<NoticeId>
) {
  const sql = yield* SqliteClient;
  const now = yield* Clock.currentTimeMillis;

  const counts = yield* Effect.forEach(
    ids,
    (id) =>
      sql`UPDATE notices SET seen_ms=${now} WHERE id=${id} AND user_id=${user} AND seen_ms IS NULL RETURNING 1`.pipe(
        Effect.map((rows) => rows.length)
      ),
    { concurrency: 1 }
  );

  const marked = counts.reduce((total, count) => total + count, 0);

  return {
    status: 200,
    outcome: "success" as const,
    body: {
      data: yield* Schema.encodeEffect(Schema.toCodecJson(MarkSeenOutcome))({ marked }),
      next: [],
    },
  } satisfies LocalMutationResult;
});
