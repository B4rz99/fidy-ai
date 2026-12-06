import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Effect, Schema } from "effect";
import { Hex } from "effect/encoding";
import { TranscriptText, TranscriptTurnId } from "../../../src/core/agent/contract";
import { digestBytes } from "../../secret-material/operations";

const ProposedAnswer = Schema.Struct({
  id: TranscriptTurnId,
  answer: TranscriptText,
});

type ProposedAnswer = typeof ProposedAnswer.Type;

const receiptHash = Effect.fnUntraced(function* (value: string) {
  return Hex.encode(yield* digestBytes(new TextEncoder().encode(value)));
});

const replaceAnswer = Effect.fn(function* (
  row: ProposedAnswer,
  input: Readonly<{ promise: TranscriptText; replacement: TranscriptText }>
) {
  const sql = yield* SqliteClient;
  const answer = TranscriptText.make(row.answer.replace(input.promise, input.replacement));
  const encoded = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.String))(answer);
  const digest = yield* receiptHash(encoded);

  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`UPDATE hosted_turns SET answer=${answer} WHERE id=${row.id} AND state='proposed'`;
      yield* sql`UPDATE hosted_whatsapp_inbound SET answer_digest=${digest} WHERE turn_id=${row.id}`;
    })
  );
});

export const replaceProposedAnswer = Effect.fn(function* (
  input: Readonly<{ promise: TranscriptText; replacement: TranscriptText }>
) {
  const sql = yield* SqliteClient;

  const rows = yield* Schema.decodeUnknownEffect(Schema.Array(ProposedAnswer))(
    yield* sql`SELECT id,answer FROM hosted_turns WHERE state='proposed' AND instr(answer,${input.promise})>0`
  );

  yield* Effect.forEach(rows, (row) => replaceAnswer(row, input));

  return rows.length;
});
