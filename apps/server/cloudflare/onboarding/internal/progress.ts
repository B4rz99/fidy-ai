import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Effect, Option, Schema } from "effect";
import { TranscriptText, type TranscriptTurnId } from "../../../src/core/agent/contract";
import type { UserId } from "../../../src/core/identity/contract";
import { nextDayDue } from "../../../src/core/onboarding/operations";
import type { WebSessionId } from "../../../src/core/web-session/contract";
import { activePaidSubscriptionCondition } from "../../../src/shell/subscription/operations";
import { forwardingStandingQuery } from "../../ingestion/contract";
import { providerCredentialQuery } from "../../provider-authentication/contract";
import { preserveStoreAlarm } from "../../runtime/sqlite/operations";
import { getWhatsAppStanding } from "./connection";

const emailCaptureOffer =
  "¿Quieres que se registren automáticamente los gastos que llegan a tu correo?";

const ForwardingStanding = Schema.Tuple([
  Schema.Struct({ registered: Schema.Literals([0, 1]), automatic: Schema.Literals([0, 1]) }),
]);

export const getForwardingStanding = Effect.fn(function* (user: UserId) {
  const sql = yield* SqliteClient;
  const query = forwardingStandingQuery(user);

  const [standing] = yield* Schema.decodeUnknownEffect(ForwardingStanding)(
    yield* sql.unsafe(query.sql, query.params)
  );

  return { registered: standing.registered === 1, automatic: standing.automatic === 1 };
});

const CredentialStanding = Schema.Tuple([Schema.Struct({ established: Schema.Literals([0, 1]) })]);

export const getProviderCredential = Effect.fn(function* (user: UserId) {
  const sql = yield* SqliteClient;
  const query = providerCredentialQuery(user);

  const [standing] = yield* Schema.decodeUnknownEffect(CredentialStanding)(
    yield* sql.unsafe(query.sql, query.params)
  );

  return standing.established === 1 ? ("established" as const) : ("missing" as const);
});

export const recordActivation = Effect.fn(function* (user: UserId, at: number) {
  const sql = yield* SqliteClient;
  yield* sql`INSERT INTO onboarding_progress(user_id,activated_ms,next_offer_ms) VALUES(${user},${at},${nextDayDue(at)}) ON CONFLICT DO NOTHING`;
});

export const amendOnboardingAnswer = Effect.fn(function* (
  input: Readonly<{ user: UserId; turn: TranscriptTurnId; answer: TranscriptText }>
) {
  const asked = Schema.decodeOption(TranscriptText)(input.answer + "\n\n" + emailCaptureOffer);

  if (Option.isNone(asked)) {
    yield* Effect.logWarning({
      component: "onboarding",
      operation: "emailCaptureOffer",
      outcome: "answer_too_long",
    });

    return input.answer;
  }

  if ((yield* getForwardingStanding(input.user)).registered) return input.answer;
  const sql = yield* SqliteClient;

  const [pending] =
    yield* sql`SELECT 1 FROM onboarding_progress WHERE user_id=${input.user} AND email_offer_turn IS NULL`;

  if (pending === undefined) return input.answer;

  return input.answer.includes(emailCaptureOffer) ? input.answer : asked.value;
});

export const recordEmailOfferDelivered = Effect.fn(function* (
  input: Readonly<{ user: UserId; turn: TranscriptTurnId }>
) {
  const sql = yield* SqliteClient;
  const offer = emailCaptureOffer;

  yield* sql`UPDATE onboarding_progress SET email_offer_turn=${input.turn} WHERE user_id=${input.user} AND email_offer_turn IS NULL AND EXISTS(SELECT 1 FROM hosted_turns WHERE id=${input.turn} AND user_id=${input.user} AND instr(answer,${offer})>0)`;
});

const NextOffer = Schema.Tuple([Schema.Struct({ due: Schema.OptionFromNullOr(Schema.Int) })]);

export const onboardingWake = Effect.fn(function* (current: number, storage: DurableObjectStorage) {
  const sql = yield* SqliteClient;

  const [next] = yield* Schema.decodeUnknownEffect(NextOffer)(
    yield* sql`SELECT min(next_offer_ms) AS due FROM onboarding_progress WHERE next_offer IS NULL`
  );

  return yield* Option.match(next.due, {
    onNone: () => Effect.succeed(false),
    onSome: (due) => preserveStoreAlarm(storage, Math.max(current, due)),
  });
});

export const isLinkReminderWanted = Effect.fn(function* (
  user: UserId,
  trialEndsAt: number,
  now: number
) {
  if ((yield* getProviderCredential(user)) === "established") return false;
  const sql = yield* SqliteClient;
  const paying = activePaidSubscriptionCondition({ userId: user, nowEpochMs: now });

  const wanted = yield* sql.unsafe(
    "SELECT 1 FROM users u WHERE u.id=? AND u.trial_ends_at_ms=? AND u.trial_ends_at_ms>? AND NOT " +
      paying.sql,
    [user, trialEndsAt, now, ...paying.params]
  );

  return wanted.length === 1;
});

export const onboardingStanding = Effect.fn(function* (user: UserId, session: WebSessionId) {
  return {
    providerCredential: yield* getProviderCredential(user),
    whatsapp: yield* getWhatsAppStanding(user, session),
  };
});
