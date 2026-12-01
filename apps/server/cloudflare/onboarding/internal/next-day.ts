import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Clock, Data, Effect, Option, Schema } from "effect";
import { IanaTimeZone } from "../../../src/core/_shared/context";
import { UserId } from "../../../src/core/identity/contract";
import { NextDayStep } from "../../../src/core/onboarding/contract";
import { decideNextDay, nextDeliveryWindow } from "../../../src/core/onboarding/operations";
import type { ConsentSubject as Subject } from "../../../src/shell/consent/contract";
import { protectConsentStatement } from "../../../src/shell/consent/operations";
import { findWhatsAppContact } from "../../agent/operations";
import type { ProactivityOffer, ProactivityOfferOutcome } from "../../insights/contract";
import { findUnansweredDisclosure } from "../../insights/operations";
import { preserveStoreAlarm } from "../../runtime/sqlite/operations";
import { readForwardingStanding } from "./progress";

const ConsentSubject = Data.taggedEnum<Subject>();

const Due = Schema.Struct({ user_id: UserId, next_offer_ms: Schema.Int, time_zone: IanaTimeZone });

type Due = typeof Due.Type;

const findDueOffer = Effect.fn(function* (now: number) {
  const sql = yield* SqliteClient;

  const guarded = protectConsentStatement({
    subject: ConsentSubject.Owner({ column: "u.id" }),
    requirement: "active",
    statement: {
      sql: "SELECT o.user_id,o.next_offer_ms,u.time_zone FROM onboarding_progress o JOIN users u ON u.id=o.user_id WHERE o.next_offer IS NULL AND o.next_offer_ms<=? AND NOT EXISTS(SELECT 1 FROM erasure_requests) ",
      params: [now],
    },
  });

  const [due] = yield* Schema.decodeUnknownEffect(Schema.Array(Due))(
    yield* sql.unsafe(guarded.sql + " LIMIT 1", guarded.params)
  );

  return Option.fromUndefinedOr(due);
});

const postpone = Effect.fn(function* (
  due: Due,
  { storage, at }: Readonly<{ storage: DurableObjectStorage; at: number }>
) {
  const sql = yield* SqliteClient;
  yield* sql`UPDATE onboarding_progress SET next_offer_ms=${at} WHERE user_id=${due.user_id} AND next_offer IS NULL`;
  yield* preserveStoreAlarm(storage, at);
});

const settleOffer = Effect.fn(function* (
  due: Due,
  settled: Readonly<{ kind: ProactivityOffer["kind"]; outcome: ProactivityOfferOutcome }>
) {
  const sql = yield* SqliteClient;
  const offered = settled.outcome === "enqueued" ? settled.kind : "none";
  yield* sql`UPDATE onboarding_progress SET next_offer=${offered} WHERE user_id=${due.user_id} AND next_offer IS NULL`;
});

const offerDue = Effect.fn(function* <E, R>(
  due: Due,
  {
    offer,
    storage,
    now,
  }: Readonly<{
    offer: (input: ProactivityOffer) => Effect.Effect<ProactivityOfferOutcome, E, R>;
    storage: DurableObjectStorage;
    now: number;
  }>
) {
  const user = due.user_id;
  const timeZone = due.time_zone;

  const step = decideNextDay({
    now,
    due: due.next_offer_ms,
    automaticForwarding: (yield* readForwardingStanding(user)).automatic,
    unansweredSince: yield* findUnansweredDisclosure(user, now),
    timeZone,
  });

  if (NextDayStep.$is("Sleep")(step)) return yield* postpone(due, { storage, at: step.until });
  const contact = yield* findWhatsAppContact(user);
  const retry = nextDeliveryWindow({ now, timeZone });

  if (Option.isNone(contact)) return yield* postpone(due, { storage, at: retry });
  const outcome = yield* offer({ user, kind: step.kind, contact: contact.value, now });

  if (outcome === "deferred") return yield* postpone(due, { storage, at: retry });
  yield* settleOffer(due, { kind: step.kind, outcome });

  if (outcome === "enqueued") yield* preserveStoreAlarm(storage, now);
});

export const advanceNextDayOffer = Effect.fn(function* <E, R>(
  offer: (input: ProactivityOffer) => Effect.Effect<ProactivityOfferOutcome, E, R>,
  storage: DurableObjectStorage
) {
  const now = yield* Clock.currentTimeMillis;
  const due = yield* findDueOffer(now);

  if (Option.isSome(due)) yield* offerDue(due.value, { offer, storage, now });
});
