import { documentInProgress, waitForDocument } from "./local-document-reply";
import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Cause, Clock, Data, Effect, Predicate, Schema } from "effect";
import { preserveStoreAlarm, withStoreCapacity } from "~/runtime/sqlite/sqlite";
import { hostedTranscriptRetentionMs, turnReplyReserveMs } from "~/agent/agent-contract";
import { CanonicalOperationId } from "~/canonical-operations/model.pure";
import { type LocalTurn, Turn, turnChannel } from "./local-turn";
import { finishTurn, propose } from "./local-turn-store";
import { executeTurn } from "./local-inference";
import { unfinishedAnswer } from "./tool-reply";
import type { TurnSettlement } from "./turn-settlement";

export const inspectTurns = Effect.fn(function* (current: number, storage: DurableObjectStorage) {
  const sql = yield* SqliteClient;

  const [active] = yield* sql`SELECT min(at) AS at FROM (
   SELECT CASE WHEN state='queued' THEN min(deadline_ms,max(${current},coalesce((SELECT offer_ms FROM hosted_whatsapp_inbound i WHERE i.turn_id=t.id),0))) ELSE deadline_ms END AS at FROM hosted_turns t WHERE state IN ('queued','running','proposed')
   UNION ALL SELECT min(i.offer_ms) FROM hosted_whatsapp_inbound i JOIN hosted_turns t ON t.id=i.turn_id AND t.user_id=i.user_id WHERE t.state='proposed' AND NOT EXISTS(SELECT 1 FROM whatsapp_deliveries w WHERE w.user_id=t.user_id AND w.family='hosted' AND w.operation_id=t.id AND w.started_ms IS NOT NULL)
 )`;

  const [retention] = yield* sql`SELECT min(at) AS at FROM (
   SELECT min(terminal_ms)+${hostedTranscriptRetentionMs + 1} AS at FROM hosted_turns WHERE terminal_ms IS NOT NULL AND request_text<>''
   UNION ALL SELECT min(active_ms)+${hostedTranscriptRetentionMs + 1} FROM hosted_agent_sessions WHERE compacted_text IS NOT NULL
   UNION ALL SELECT min(day_ms)+${hostedTranscriptRetentionMs + 1} FROM hosted_compaction_budgets
   UNION ALL SELECT min(expires_ms)+1 FROM hosted_confirmations
 )`;

  const deadlines = [active?.at, retention?.at].filter(Predicate.isNumber);

  return deadlines.length > 0
    ? yield* preserveStoreAlarm(storage, Math.max(current, Math.min(...deadlines)))
    : false;
});

const expirePersonalTurnContent = Effect.fn(function* (now: number) {
  const sql = yield* SqliteClient,
    cutoff = now - hostedTranscriptRetentionMs;

  const due =
    yield* sql`SELECT id FROM hosted_turns WHERE terminal_ms<${cutoff} AND request_text<>'' ORDER BY terminal_ms,id LIMIT 32`;

  yield* Effect.forEach(
    due,
    Effect.fnUntraced(function* (row) {
      const id = yield* Schema.decodeUnknownEffect(Schema.String)(row.id);
      yield* sql`DELETE FROM hosted_transcript WHERE turn_id=${id}`;
      yield* sql`DELETE FROM hosted_whatsapp_inbound WHERE turn_id=${id}`;
      yield* sql`DELETE FROM hosted_confirmations WHERE issued_turn=${id}`;
      yield* sql`UPDATE hosted_turns SET request_text='',answer=NULL,receipt_digest=NULL,receipt_value=NULL,proposal_iteration=NULL WHERE id=${id}`;
    }),
    { discard: true }
  );

  yield* sql`UPDATE hosted_agent_sessions SET compacted_text=NULL,compacted_through=0 WHERE id IN(SELECT id FROM hosted_agent_sessions WHERE active_ms<${cutoff} AND compacted_text IS NOT NULL ORDER BY active_ms LIMIT 32)`;
  yield* sql`DELETE FROM hosted_compaction_budgets WHERE rowid IN(SELECT rowid FROM hosted_compaction_budgets WHERE day_ms<${cutoff} ORDER BY day_ms LIMIT 32)`;
  yield* sql`DELETE FROM hosted_confirmations WHERE issued_turn IN(SELECT issued_turn FROM hosted_confirmations WHERE expires_ms<${now} ORDER BY expires_ms LIMIT 32)`;
  yield* sql`DELETE FROM hosted_agent_sessions WHERE id IN(SELECT id FROM hosted_agent_sessions WHERE active_ms<${cutoff} AND NOT EXISTS(SELECT 1 FROM hosted_turns WHERE session_id=hosted_agent_sessions.id) LIMIT 32)`;
});

type RecoveredTurn = Data.TaggedEnum<{
  Idle: {};
  Abandoned: Readonly<{ turn: LocalTurn }>;
  Admitted: Readonly<{ turn: LocalTurn }>;
}>;

const RecoveredTurn = Data.taggedEnum<RecoveredTurn>();

const startTurn = Effect.fn(function* (
  turn: LocalTurn,
  state: unknown,
  { current, storage }: Readonly<{ current: number; storage: DurableObjectStorage }>
) {
  const sql = yield* SqliteClient;
  yield* preserveStoreAlarm(storage, turn.deadline_ms);

  if (state === "queued" && (yield* waitForDocument(turn, current, storage))) {
    return RecoveredTurn.Idle();
  }

  const marked =
    yield* sql`UPDATE hosted_turns SET state='running' WHERE id=${turn.id} AND state='queued' RETURNING id`;

  return marked.length === 0 ? RecoveredTurn.Idle() : RecoveredTurn.Admitted({ turn });
});

const claim = Effect.fn(function* (storage: DurableObjectStorage, owns: (id: string) => boolean) {
  const sql = yield* SqliteClient,
    current = yield* Clock.currentTimeMillis;

  yield* expirePersonalTurnContent(current);

  const [pending] =
    yield* sql`SELECT * FROM hosted_turns WHERE state IN ('queued','running','proposed') LIMIT 1`;

  if (pending === undefined) {
    yield* inspectTurns(current, storage);

    return RecoveredTurn.Idle();
  }

  const turn = yield* Schema.decodeUnknownEffect(Turn)(pending);

  if (!owns(turn.user_id)) return RecoveredTurn.Idle();

  const erasing =
    (yield* sql`SELECT 1 FROM erasure_requests WHERE user_id=${turn.user_id}`).length === 1;

  if (!erasing && turn.deadline_ms > current) {
    return yield* startTurn(turn, pending.state, { current, storage });
  }

  if (!erasing && pending.state !== "proposed") return RecoveredTurn.Abandoned({ turn });

  yield* finishTurn({ turnId: turn.id, user: turn.user_id }, "interrupted", current);
  yield* inspectTurns(current, storage);

  return RecoveredTurn.Idle();
});

const answerUnfinished = Effect.fn(function* (turn: LocalTurn, storage: DurableObjectStorage) {
  const sql = yield* SqliteClient;
  const now = yield* Clock.currentTimeMillis;
  yield* sql`UPDATE hosted_turns SET state='running',deadline_ms=max(deadline_ms,${now + turnReplyReserveMs}) WHERE id=${turn.id} AND user_id=${turn.user_id} AND state IN ('queued','running')`;

  const calls = yield* Schema.decodeUnknownEffect(
    Schema.Array(Schema.Struct({ operation: CanonicalOperationId, outcome: Schema.String }))
  )(yield* sql`SELECT operation,outcome FROM hosted_tool_calls WHERE turn_id=${turn.id}`);

  const text = unfinishedAnswer({ calls, documentInProgress: yield* documentInProgress(turn) });
  yield* preserveStoreAlarm(storage, yield* propose(turn, text, 1));
}, withStoreCapacity("required"));

const settleUnfinished = Effect.fn(function* (
  turn: LocalTurn,
  reason: "interrupted" | "failed",
  storage: DurableObjectStorage
) {
  const sql = yield* SqliteClient;

  const unfinished =
    yield* sql`SELECT 1 FROM hosted_turns WHERE id=${turn.id} AND state IN ('queued','running')`;

  if (unfinished.length === 0) return;

  const answered =
    turnChannel(turn) === "whatsapp" &&
    (yield* answerUnfinished(turn, storage).pipe(
      Effect.tapError(() =>
        Effect.logWarning({
          component: "agent",
          operation: "answerUnfinishedTurn",
          outcome: "unavailable",
        })
      ),
      Effect.isSuccess
    ));

  if (answered) return;
  const current = yield* Clock.currentTimeMillis;
  yield* finishTurn({ turnId: turn.id, user: turn.user_id }, reason, current).pipe(
    withStoreCapacity("required")
  );
  yield* inspectTurns(current, storage);
});

export const recoverTurns = Effect.fn(function* (
  env: Parameters<typeof executeTurn>[0],
  {
    storage,
    owns,
    settlement,
  }: Readonly<{
    storage: DurableObjectStorage;
    owns: (id: string) => boolean;
    settlement: TurnSettlement;
  }>
) {
  const recovered = yield* claim(storage, owns).pipe(withStoreCapacity("required"));

  if (RecoveredTurn.$is("Idle")(recovered)) return { attempted: 0, failed: 0 };
  const { turn } = recovered;

  if (RecoveredTurn.$is("Abandoned")(recovered)) {
    yield* settleUnfinished(turn, "interrupted", storage).pipe(
      Effect.ensuring(settlement.announce)
    );

    return { attempted: 0, failed: 0 };
  }

  const remaining = turn.deadline_ms - turnReplyReserveMs - (yield* Clock.currentTimeMillis);

  yield* executeTurn(env, turn, storage).pipe(
    Effect.timeout(Math.max(0, remaining)),
    Effect.catch((failure) =>
      Effect.logWarning({
        component: "agent",
        operation: "executeTurn",
        channel: turnChannel(turn),
        outcome: Cause.isTimeoutError(failure) ? "deadline_exceeded" : "failed",
      }).pipe(Effect.andThen(settleUnfinished(turn, "failed", storage)))
    ),
    Effect.ensuring(settlement.announce)
  );

  return { attempted: 1, failed: 0 };
});
