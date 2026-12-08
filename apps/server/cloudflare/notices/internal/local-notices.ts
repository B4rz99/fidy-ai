import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Clock, DateTime, Effect, Option, Schema } from "effect";
import type { UserId } from "../../../src/core/identity/contract";
import { Notice, NoticeId } from "../../../src/core/notices/contract";
import { noticePolicy } from "../../../src/core/notices/operations";
import { AgentNotice, MarkSeenOutcome } from "../../../src/shell/notices/contract";
import {
  type SuggestedOperationCaller,
  checkpointSuggestedOperations,
  suggestOperation,
} from "../../../src/shell/canonical-operations/operations";
import type { LocalMutationResult } from "../../canonical-admission/contract";
import { NextStep } from "../../../src/shell/public-http/contract";
import { noticeStillWanted } from "./freshness";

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

  const rows = yield* Schema.decodeUnknownEffect(Schema.Array(NoticeRow))(
    yield* sql`SELECT id,notice_json,staged_ms,seen_ms FROM notices WHERE user_id=${user} AND agent_visible=1 AND not_before_ms<=${current} AND retain_until_ms>${current} ORDER BY staged_ms DESC,id DESC LIMIT ${pageSize}`
  );

  const decoded = yield* Effect.forEach(rows, (row) =>
    Schema.decodeEffect(Schema.fromJsonString(Notice))(row.notice_json).pipe(
      Effect.map((notice) => ({
        id: row.id,
        notice,
        stagedAt: DateTime.makeUnsafe(row.staged_ms),
        seenAt: Option.fromNullOr(row.seen_ms).pipe(Option.map(DateTime.makeUnsafe)),
      }))
    )
  );

  return yield* Effect.filter(decoded, (row) =>
    noticeStillWanted(user, noticePolicy(row.notice).wantedWhile, current)
  );
});

type UnreadCursor = Readonly<{ staged: number; id: string }>;

const unreadRows = Effect.fn(function* (
  user: UserId,
  current: number,
  cursor: Option.Option<UnreadCursor>
) {
  const sql = yield* SqliteClient;

  const rows = Option.isNone(cursor)
    ? yield* sql`SELECT id,notice_json,staged_ms,seen_ms FROM notices WHERE user_id=${user} AND seen_ms IS NULL AND agent_visible=1 AND not_before_ms<=${current} AND retain_until_ms>${current} ORDER BY staged_ms DESC,id DESC LIMIT ${pageSize}`
    : yield* sql`SELECT id,notice_json,staged_ms,seen_ms FROM notices WHERE user_id=${user} AND seen_ms IS NULL AND agent_visible=1 AND not_before_ms<=${current} AND retain_until_ms>${current} AND (staged_ms<${cursor.value.staged} OR staged_ms=${cursor.value.staged} AND id<${cursor.value.id}) ORDER BY staged_ms DESC,id DESC LIMIT ${pageSize}`;

  return yield* Schema.decodeUnknownEffect(Schema.Array(NoticeRow))(rows);
});

const firstWanted = Effect.fnUntraced(function* (
  user: UserId,
  current: number,
  rows: ReadonlyArray<typeof NoticeRow.Type>
) {
  return yield* Effect.reduce(
    rows,
    () => false,
    (found, row) => {
      if (found) return Effect.succeed(true);

      return Effect.gen(function* () {
        const notice = yield* Schema.decodeEffect(Schema.fromJsonString(Notice))(row.notice_json);

        return yield* noticeStillWanted(user, noticePolicy(notice).wantedWhile, current);
      });
    }
  );
});

const unreadExists = Effect.fnUntraced(function* (user: UserId, current: number) {
  let cursor = Option.none<UnreadCursor>();
  let found = false;
  let done = false;

  yield* Effect.whileLoop({
    while: () => !found && !done,
    body: () =>
      Effect.gen(function* () {
        const rows = yield* unreadRows(user, current, cursor);

        if (rows.length === 0) {
          done = true;

          return;
        }

        found = yield* firstWanted(user, current, rows);

        if (rows.length < pageSize) {
          done = true;

          return;
        }

        const last = rows.at(-1);

        if (last === undefined) {
          done = true;

          return;
        }

        cursor = Option.some({ staged: last.staged_ms, id: last.id });
      }),
    step: () => undefined,
  });

  return found;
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
