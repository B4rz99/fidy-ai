import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Array as Arr, Clock, Effect, Option, Order, Predicate, Schema } from "effect";
import {
  CompactedConversationOutput,
  ToolSucceeded,
  TranscriptEntry,
  TranscriptText,
} from "~/agent/model.pure";
import {
  defaultCompactionMaximumTokens,
  defaultCompactionTriggerTokens,
  shouldCompactConversation,
} from "~/agent/decisions.pure";
import type { HostedInferenceError, HostedInferenceService } from "~/hosted-inference/declarations";
import type { SqlClient } from "effect/sql";
import type { StoreCapacity } from "~/runtime/sqlite/sqlite-contract";
import { withStoreCapacity } from "~/runtime/sqlite/sqlite";
import { type LocalTurn } from "./local-turn";
import { liveTurn } from "./local-turn-store";
import { AgentUnavailable } from "~/agent/agent-contract";

const maximumRetainedEntries = 200;

const maximumRetainedBytes = 2 * defaultCompactionTriggerTokens;

const modelEntry = (entry: TranscriptEntry): TranscriptEntry =>
  Predicate.isTagged(entry, "UserTranscriptEntry") && entry.text.startsWith("CONFIRMAR ")
    ? { ...entry, text: TranscriptText.make("Confirmé la operación revisada.") }
    : entry;

const dayMs = 86400000;

export const continuity = Effect.fn(function* (
  turn: LocalTurn,
  mode: "newest" | "prefix" = "newest"
) {
  const sql = yield* SqliteClient;

  const [held] =
    yield* sql`SELECT compacted_text AS text,compacted_through AS cursor FROM hosted_agent_sessions WHERE user_id=${turn.user_id} AND id=${turn.session_id}`;

  const summary = yield* Schema.decodeUnknownEffect(
    Schema.Struct({ text: Schema.NullOr(Schema.String), cursor: Schema.Int })
  )(held);

  const rows = yield* Schema.decodeUnknownEffect(
    Schema.Array(
      Schema.Struct({
        sequence: Schema.Int,
        entry_json: TranscriptEntry.pipe(Schema.toCodecJson, Schema.fromJsonString),
        bytes: Schema.Int,
      })
    )
  )(
    yield* sql`SELECT e.sequence,e.entry_json,octet_length(e.entry_json) AS bytes FROM hosted_transcript e JOIN hosted_turns t ON t.id=e.turn_id AND t.session_id=e.session_id
    WHERE t.user_id=${turn.user_id} AND e.session_id=${turn.session_id} AND t.state IN ('completed','failed','interrupted') AND e.sequence>${summary.cursor} ORDER BY e.sequence ${sql.literal(mode === "newest" ? "DESC" : "ASC")} LIMIT 201`
  );

  let bytes = 0;

  const kept = Arr.takeWhile(rows, (row, index) => {
    bytes += row.bytes;

    return index < maximumRetainedEntries && (mode === "prefix" || bytes <= maximumRetainedBytes);
  });

  const nextTurn = rows[kept.length]?.entry_json.turnId;

  return {
    summary,
    rows: kept
      .filter((row) => row.entry_json.turnId !== nextTurn)
      .map((row) => ({ ...row, entry_json: modelEntry(row.entry_json) })),
  };
});

const reserve = Effect.fn(function* (turn: LocalTurn) {
  const now = yield* Clock.currentTimeMillis,
    sql = yield* SqliteClient;

  yield* liveTurn(turn, now);
  const day = Math.floor(now / dayMs) * dayMs;

  const granted =
    yield* sql`INSERT INTO hosted_compaction_budgets(user_id,day_ms,used) VALUES(${turn.user_id},${day},1) ON CONFLICT(user_id,day_ms) DO UPDATE SET used=used+1 WHERE used<3 RETURNING 1`;

  return granted.length === 1;
});

export type LocalInferenceServices = SqliteClient | SqlClient.SqlClient | StoreCapacity;

type Continuity = Effect.Success<ReturnType<typeof continuity>>;

type HeldEntry = Continuity["rows"][number];

const succeededResult = ({ entry_json }: HeldEntry): boolean =>
  Predicate.isTagged(entry_json, "CanonicalToolResultEntry") &&
  Predicate.isTagged(entry_json.outcome, "Succeeded");

const smallestFirst = Order.mapInput(Order.Number, (row: HeldEntry) => row.bytes);

const leaveOutResult = (entry: TranscriptEntry): TranscriptEntry =>
  Predicate.isTagged(entry, "CanonicalToolResultEntry")
    ? {
        ...entry,
        outcome: ToolSucceeded.make({
          output: {
            code: "tool_result_too_large",
            message:
              "The call succeeded. Its result was left out because the Turn is too large to send.",
          },
        }),
      }
    : entry;

const exceedsCapacity = ({ reason }: HostedInferenceError): boolean =>
  Predicate.isTagged(reason, "CapacityExceeded");

const largestFit = Effect.fnUntraced(function* <A, E, R>(
  most: number,
  prepare: (count: number) => Effect.Effect<Option.Option<A>, E, R>
) {
  let largest = yield* prepare(most);
  let fitting = Option.isSome(largest) ? most : 0;
  let tooLarge = most;

  while (tooLarge - fitting > 1) {
    const count = Math.floor((fitting + tooLarge) / 2);
    const smaller = yield* prepare(count);

    if (Option.isSome(smaller)) {
      largest = smaller;
      fitting = count;
    } else {
      tooLarge = count;
    }
  }

  return largest;
});

const prepareLargestRequest = Effect.fn(function* (
  { summary, rows }: Continuity,
  inference: HostedInferenceService<LocalInferenceServices>
) {
  const turns = Array.from(Map.groupBy(rows, (row) => row.entry_json.turnId).values());

  const prepare = Effect.fn(
    function* (prefix: ReadonlyArray<HeldEntry>, leftOut: ReadonlyArray<HeldEntry>) {
      const prepared = yield* inference.prepareStructured({
        purpose: "conversation-compaction",
        outputSchema: CompactedConversationOutput,
        context: {
          prior: Option.fromNullishOr(summary.text),
          entries: prefix.map((row) =>
            leftOut.includes(row) ? leaveOutResult(row.entry_json) : row.entry_json
          ),
        },
      });

      return Option.some({ prefix, prepared });
    },
    Effect.catchIf(exceedsCapacity, () => Effect.succeedNone)
  );

  const completeTurns = yield* largestFit(turns.length, (count) =>
    prepare(turns.slice(0, count).flat(), [])
  );

  if (Option.isSome(completeTurns)) return completeTurns;
  const oldest = turns.slice(0, 1).flat();
  const results = Arr.sort(oldest.filter(succeededResult), smallestFirst);

  return yield* largestFit(results.length, (count) => prepare(oldest, results.slice(count - 1)));
});

export const compact = Effect.fn(function* (
  turn: LocalTurn,
  inference: HostedInferenceService<LocalInferenceServices>
) {
  const snapshot = yield* Effect.gen(function* () {
    yield* liveTurn(turn, yield* Clock.currentTimeMillis);

    return yield* continuity(turn, "prefix");
  }).pipe(withStoreCapacity("required"));

  const entries = snapshot.rows.map((row) => row.entry_json);

  if (
    !shouldCompactConversation({
      entryCount: entries.length,
      tokenCount: yield* inference.countTranscript(entries),
    })
  ) {
    return;
  }

  const largest = yield* prepareLargestRequest(snapshot, inference);

  if (Option.isNone(largest)) return;
  const { prefix, prepared } = largest.value;
  const newest = prefix.at(-1);

  if (newest === undefined) return;

  if (!(yield* reserve(turn).pipe(withStoreCapacity("required")))) return;

  const { compactedConversation } = yield* prepared.execute;

  if ((yield* inference.countText(compactedConversation)) > defaultCompactionMaximumTokens) return;
  yield* Effect.gen(function* () {
    yield* liveTurn(turn, yield* Clock.currentTimeMillis);
    const sql = yield* SqliteClient;

    const selected = yield* Schema.encodeEffect(
      Schema.Tuple([Schema.Int, Schema.String]).pipe(Schema.Array, Schema.fromJsonString)
    )(prefix.map(({ sequence, entry_json }) => [sequence, entry_json.id] as const));

    const written =
      yield* sql`UPDATE hosted_agent_sessions SET compacted_text=${compactedConversation},compacted_through=${newest.sequence}
      WHERE user_id=${turn.user_id} AND id=${turn.session_id} AND compacted_through=${snapshot.summary.cursor}
      AND (SELECT count(*) FROM hosted_transcript WHERE session_id=${turn.session_id} AND sequence<=${newest.sequence})=${prefix.length}
      AND NOT EXISTS(SELECT 1 FROM json_each(${selected}) AS expected WHERE NOT EXISTS(
        SELECT 1 FROM hosted_transcript e JOIN hosted_turns t ON t.id=e.turn_id AND t.user_id=${turn.user_id}
        WHERE e.session_id=${turn.session_id} AND e.sequence=json_extract(expected.value,'$[0]') AND json_extract(e.entry_json,'$.id')=json_extract(expected.value,'$[1]') AND t.state IN ('completed','interrupted','failed')
      )) RETURNING id`;

    if (written.length === 1) {
      const removed =
        yield* sql`DELETE FROM hosted_transcript WHERE session_id=${turn.session_id} AND sequence<=${newest.sequence} RETURNING 1`;

      if (removed.length !== prefix.length) return yield* new AgentUnavailable();
    }
  }).pipe(withStoreCapacity("required"));
});
