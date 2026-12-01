import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Effect, Option, Schema } from "effect";
import { TranscriptText } from "../../../src/core/agent/contract";

const requestLeadMs = 259_200_000;

const linkRequest =
  "Antes de que termine tu prueba, vincula tu cuenta de Google o Microsoft para recuperar Fidy si pierdes este WhatsApp. Inicia sesión en https://app.fidyapp.com/login y aprueba el código aquí en el chat.";

export const withProviderLinkRequest = Effect.fn(function* (
  input: Readonly<{ user: string; turn: string; answer: TranscriptText; now: number }>
) {
  const sql = yield* SqliteClient;

  const due =
    yield* sql`SELECT 1 FROM users u WHERE u.id=${input.user} AND u.trial_ends_at_ms>${input.now} AND u.trial_ends_at_ms-${requestLeadMs}<=${input.now} AND NOT EXISTS(SELECT 1 FROM provider_credentials c WHERE c.user_id=u.id) AND NOT EXISTS(SELECT 1 FROM hosted_turns t WHERE t.user_id=u.id AND instr(t.answer,${linkRequest})>0) AND NOT EXISTS(SELECT 1 FROM onboarding_activations o WHERE o.user_id=u.id AND o.email_offer_turn=${input.turn})`;

  if (due.length === 0) return input.answer;

  const requested = Schema.decodeOption(TranscriptText)(input.answer + "\n\n" + linkRequest);

  if (Option.isSome(requested)) return requested.value;
  yield* Effect.logWarning({
    component: "identity",
    operation: "providerLinkRequest",
    outcome: "answer_too_long",
  });

  return input.answer;
});
