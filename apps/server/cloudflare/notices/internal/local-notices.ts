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
import { markNoticesSeen as markWhatsappNoticesSeen } from "../../whatsapp/operations";
import { NextStep } from "../../../src/shell/public-http/contract";

const pageSize = 50;

const nextOperationsLimit = 3;

const listNoticesOperation = "notices.listNotices";

const UnseenRow = Schema.Struct({
  id: NoticeId,
  notice_json: Schema.String,
  staged_ms: Schema.Int,
});

const unseenCondition =
  "user_id=? AND seen_ms IS NULL AND kind<>'WhatsAppConnected' AND not_before_ms<=? AND retain_until_ms>?";

export const unreadNoticeCount = Effect.fn(function* (user: UserId, current: number) {
  const sql = yield* SqliteClient;

  const [row] = yield* sql.unsafe(
    `SELECT count(*) AS unread FROM whatsapp_notices WHERE ${unseenCondition}`,
    [user, current, current]
  );

  return (yield* Schema.decodeUnknownEffect(Schema.Struct({ unread: Schema.Int }))(row)).unread;
});

export const readLocalNotices = Effect.fn(function* (user: UserId) {
  const sql = yield* SqliteClient;
  const now = yield* Clock.currentTimeMillis;

  const rows = yield* Schema.decodeUnknownEffect(Schema.Array(UnseenRow))(
    yield* sql.unsafe(
      `SELECT id,notice_json,staged_ms FROM whatsapp_notices WHERE ${unseenCondition} ORDER BY staged_ms DESC,id DESC LIMIT ${pageSize}`,
      [user, now, now]
    )
  );

  const notices = yield* Effect.forEach(rows, (row) =>
    Schema.decodeEffect(Schema.fromJsonString(Notice))(row.notice_json).pipe(
      Effect.map((notice) => ({
        id: row.id,
        notice,
        stagedAt: DateTime.makeUnsafe(row.staged_ms),
      }))
    )
  );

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

  if ((yield* unreadNoticeCount(user, yield* Clock.currentTimeMillis)) === 0) return body;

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
  const marked = yield* markWhatsappNoticesSeen(user, ids);

  return {
    status: 200,
    outcome: "success" as const,
    body: {
      data: yield* Schema.encodeEffect(Schema.toCodecJson(MarkSeenOutcome))({ marked }),
      next: [],
    },
  } satisfies LocalMutationResult;
});
