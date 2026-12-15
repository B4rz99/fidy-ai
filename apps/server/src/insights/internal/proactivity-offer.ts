import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Effect, Option, Result, Schema } from "effect";
import { dayMs } from "~/core/_shared/time";
import type { UserId } from "~/core/identity/contract";
import { newId } from "../../../cloudflare/secret-material/operations";
import type { ProactivityOffer, ProactivityOfferOutcome } from "~/insights/insights-contract";
import { type ChoiceSenders, enqueueDisclosure } from "./local-reminder-choice";

export type ProactivitySenders<E, R> = Readonly<{
  [Kind in keyof ChoiceSenders]: Effect.Effect<ChoiceSenders[Kind], E, R>;
}>;

const senderFor = <E, R>(
  kind: ProactivityOffer["kind"],
  senders: ProactivitySenders<E, R>
): Effect.Effect<Option.Option<ChoiceSenders>, E, R> =>
  kind === "weekly-summary"
    ? Effect.map(
        senders.weekly,
        Option.map((weekly): ChoiceSenders => ({
          weekly: Option.some(weekly),
          category: Option.none(),
        }))
      )
    : Effect.map(
        senders.category,
        Option.map((category): ChoiceSenders => ({
          category: Option.some(category),
          weekly: Option.none(),
        }))
      );

export const offerProactivity = Effect.fn(function* <E, R>(
  offer: ProactivityOffer,
  senders: ProactivitySenders<E, R>
) {
  const sql = yield* SqliteClient;

  const [granted] =
    yield* sql`SELECT 1 FROM proactive_grants WHERE user_id=${offer.user} AND kind=${offer.kind} AND revoked_at_ms IS NULL`;

  if (granted !== undefined) return "settled" satisfies ProactivityOfferOutcome;
  const built = yield* Effect.result(senderFor(offer.kind, senders));

  if (Result.isFailure(built)) return "deferred" satisfies ProactivityOfferOutcome;

  if (Option.isNone(built.success)) return "settled" satisfies ProactivityOfferOutcome;

  const id = yield* enqueueDisclosure(
    {
      userId: offer.user,
      portfolioId: offer.contact.portfolio,
      bsuid: offer.contact.bsuid,
      businessPhoneNumberId: offer.contact.endpoint,
      occurredAtMs: offer.now,
      messageId: "onboarding:" + newId(),
    },
    { kind: offer.kind, senders: built.success.value, now: offer.now }
  );

  return Option.isSome(id)
    ? ("enqueued" satisfies ProactivityOfferOutcome)
    : ("deferred" satisfies ProactivityOfferOutcome);
});

const Unanswered = Schema.Tuple([Schema.Struct({ created: Schema.OptionFromNullOr(Schema.Int) })]);

export const findUnansweredDisclosure = Effect.fn(function* (user: UserId, now: number) {
  const sql = yield* SqliteClient;

  const [row] = yield* Schema.decodeUnknownEffect(Unanswered)(
    yield* sql`SELECT max(o.created_ms) AS created FROM reminder_disclosures o WHERE o.user_id=${user} AND o.created_ms>${now - dayMs} AND NOT EXISTS(SELECT 1 FROM reminder_choices c WHERE c.offer_id=o.id)`
  );

  return row.created;
});
