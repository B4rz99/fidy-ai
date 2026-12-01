import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Clock, Effect, Option, Result, Schema } from "effect";
import { UserId } from "../../../src/core/identity/contract";
import { protectConsentStatement } from "../../../src/shell/consent/operations";
import { latestWhatsAppContact } from "../../agent/operations";
import { preserveStoreAlarm } from "../../runtime/sqlite/operations";
import { newId } from "../../secret-material/operations";
import { disclosureWindowAt } from "./category-window";
import { ConsentSubject } from "./consent-subject";
import { type ChoiceSenders, enqueueDisclosure } from "./local-reminder-choice";

const dayMs = 86_400_000;

const Due = Schema.Struct({ user_id: UserId, automatic: Schema.Literals([0, 1]) });

type NextOffer = "weekly-summary" | "manual-entry-reminder";

export type OnboardingSenders<E, R> = Readonly<{
  [Kind in keyof ChoiceSenders]: Effect.Effect<ChoiceSenders[Kind], E, R>;
}>;

const senderFor = <E, R>(
  kind: NextOffer,
  senders: OnboardingSenders<E, R>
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

const offered = Effect.fn(function* <E, R>(
  row: typeof Due.Type,
  {
    kind,
    senders,
    now,
  }: Readonly<{ kind: NextOffer; senders: OnboardingSenders<E, R>; now: number }>
) {
  const sql = yield* SqliteClient;

  const [granted] =
    yield* sql`SELECT 1 FROM proactive_grants WHERE user_id=${row.user_id} AND kind=${kind} AND revoked_at_ms IS NULL`;

  if (granted !== undefined) return "settled" as const;
  const built = yield* Effect.result(senderFor(kind, senders));

  if (Result.isFailure(built)) return "deferred" as const;

  if (Option.isNone(built.success)) return "settled" as const;
  const contact = yield* latestWhatsAppContact(row.user_id);

  if (Option.isNone(contact)) return "deferred" as const;

  const id = yield* enqueueDisclosure(
    {
      userId: row.user_id,
      portfolioId: contact.value.portfolio,
      bsuid: contact.value.bsuid,
      businessPhoneNumberId: contact.value.endpoint,
      occurredAtMs: now,
      messageId: "onboarding:" + newId(),
    },
    { kind, senders: built.success.value, now }
  );

  return Option.isSome(id) ? ("sent" as const) : ("settled" as const);
});

const postpone = Effect.fn(function* (
  row: typeof Due.Type,
  { storage, at }: Readonly<{ storage: DurableObjectStorage; at: number }>
) {
  const sql = yield* SqliteClient;
  yield* sql`UPDATE onboarding_activations SET next_offer_ms=${at} WHERE user_id=${row.user_id} AND next_offer IS NULL`;
  yield* preserveStoreAlarm(storage, at);
});

const settle = Effect.fn(function* <E, R>(
  row: typeof Due.Type,
  {
    senders,
    storage,
    now,
  }: Readonly<{ senders: OnboardingSenders<E, R>; storage: DurableObjectStorage; now: number }>
) {
  const sql = yield* SqliteClient;

  const [outstanding] =
    yield* sql`SELECT max(o.created_ms) AS created FROM reminder_disclosures o WHERE o.user_id=${row.user_id} AND o.created_ms>${now - dayMs} AND NOT EXISTS(SELECT 1 FROM reminder_choices c WHERE c.offer_id=o.id)`;

  const pending = yield* Schema.decodeUnknownEffect(Schema.NullOr(Schema.Int))(
    outstanding?.created
  );

  const window = disclosureWindowAt(pending === null ? now : pending + dayMs);

  if (window !== now) return yield* postpone(row, { storage, at: window });

  const kind: NextOffer = row.automatic === 1 ? "weekly-summary" : "manual-entry-reminder";
  const attempt = yield* offered(row, { kind, senders, now });

  if (attempt === "deferred") {
    return yield* postpone(row, { storage, at: disclosureWindowAt(now + dayMs) });
  }

  yield* sql`UPDATE onboarding_activations SET next_offer=${attempt === "sent" ? kind : "none"} WHERE user_id=${row.user_id} AND next_offer IS NULL`;

  if (attempt === "sent") yield* preserveStoreAlarm(storage, now);
});

export const offerNextDay = Effect.fn(function* <E, R>(
  senders: OnboardingSenders<E, R>,
  storage: DurableObjectStorage
) {
  const sql = yield* SqliteClient,
    now = yield* Clock.currentTimeMillis;

  const guarded = protectConsentStatement({
    subject: ConsentSubject.Owner({ column: "u.id" }),
    requirement: "active",
    statement: {
      sql: "SELECT o.user_id,EXISTS(SELECT 1 FROM forwarded_email_receipts r WHERE r.user_id=o.user_id AND r.admission='automatic') AS automatic FROM onboarding_activations o JOIN users u ON u.id=o.user_id WHERE o.next_offer IS NULL AND o.next_offer_ms<=? AND NOT EXISTS(SELECT 1 FROM erasure_requests) ",
      params: [now],
    },
  });

  const due = yield* Schema.decodeUnknownEffect(Schema.Array(Due))(
    yield* sql.unsafe(guarded.sql + " LIMIT 1", guarded.params)
  );

  yield* Effect.forEach(due, (row) => settle(row, { senders, storage, now }), { discard: true });
});

export const repairNextDayOffer = Effect.fn(function* (
  current: number,
  storage: DurableObjectStorage
) {
  const sql = yield* SqliteClient;

  const [next] =
    yield* sql`SELECT min(next_offer_ms) AS due FROM onboarding_activations WHERE next_offer IS NULL`;

  const due = yield* Schema.decodeUnknownEffect(Schema.NullOr(Schema.Int))(next?.due);

  return due === null ? false : yield* preserveStoreAlarm(storage, Math.max(current, due));
});
