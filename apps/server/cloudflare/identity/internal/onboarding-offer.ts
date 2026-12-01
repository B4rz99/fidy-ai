import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Effect, Option, Schema } from "effect";
import { TranscriptText, type TranscriptTurnId } from "../../../src/core/agent/contract";
import type { UserId } from "../../../src/core/identity/contract";

export const emailCaptureOffer =
  "¿Quieres que se registren automáticamente los gastos que llegan a tu correo?";

export const withEmailCaptureOffer = Effect.fn(function* (
  input: Readonly<{ user: UserId; turn: TranscriptTurnId; answer: TranscriptText }>
) {
  const asked = Schema.decodeOption(TranscriptText)(input.answer + "\n\n" + emailCaptureOffer);

  if (Option.isNone(asked)) {
    yield* Effect.logWarning({
      component: "identity",
      operation: "emailCaptureOffer",
      outcome: "answer_too_long",
    });

    return input.answer;
  }

  const sql = yield* SqliteClient;

  const offered =
    yield* sql`UPDATE onboarding_activations SET email_offer_turn=${input.turn} WHERE user_id=${input.user} AND email_offer_turn IS NULL AND NOT EXISTS(SELECT 1 FROM forwarding_addresses WHERE user_id=${input.user} AND route_registered=1) RETURNING 1`;

  return offered.length === 1 ? asked.value : input.answer;
});
