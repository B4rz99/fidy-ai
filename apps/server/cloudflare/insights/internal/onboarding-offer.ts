import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Clock, Effect, Option, Schema } from "effect";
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

const offered = Effect.fn(function* (
  row: typeof Due.Type,
  { kind, senders, now }: Readonly<{ kind: NextOffer; senders: ChoiceSenders; now: number }>
) {
  const sql = yield* SqliteClient;

  const available =
    kind === "weekly-summary" ? Option.isSome(senders.weekly) : Option.isSome(senders.category);

  const [granted] =
    yield* sql`SELECT 1 FROM proactive_grants WHERE user_id=${row.user_id} AND kind=${kind} AND revoked_at_ms IS NULL`;

  if (!available || granted !== undefined) return false;
  const contact = yield* latestWhatsAppContact(row.user_id);

  if (Option.isNone(contact)) return false;

  const id = yield* enqueueDisclosure(
    {
      userId: row.user_id,
      portfolioId: contact.value.portfolio,
      bsuid: contact.value.bsuid,
      businessPhoneNumberId: contact.value.endpoint,
      occurredAtMs: now,
      messageId: "onboarding:" + newId(),
    },
    { kind, senders, now }
  );

  return Option.isSome(id);
});

const settle = Effect.fn(function* (
  row: typeof Due.Type,
  {
    senders,
    storage,
    now,
  }: Readonly<{ senders: ChoiceSenders; storage: DurableObjectStorage; now: number }>
) {
  const sql = yield* SqliteClient;

  const [outstanding] =
    yield* sql`SELECT max(o.created_ms) AS created FROM reminder_disclosures o WHERE o.user_id=${row.user_id} AND o.created_ms>${now - dayMs} AND NOT EXISTS(SELECT 1 FROM reminder_choices c WHERE c.offer_id=o.id)`;

  const pending = yield* Schema.decodeUnknownEffect(Schema.NullOr(Schema.Int))(
    outstanding?.created
  );

  const window = disclosureWindowAt(pending === null ? now : pending + dayMs);

  if (window !== now) {
    yield* sql`UPDATE onboarding_activations SET next_offer_ms=${window} WHERE user_id=${row.user_id}`;
    yield* preserveStoreAlarm(storage, window);

    return;
  }

  const kind: NextOffer = row.automatic === 1 ? "weekly-summary" : "manual-entry-reminder";
  const sent = yield* offered(row, { kind, senders, now });
  yield* sql`UPDATE onboarding_activations SET next_offer=${sent ? kind : "none"} WHERE user_id=${row.user_id} AND next_offer IS NULL`;

  if (sent) yield* preserveStoreAlarm(storage, now);
});

export const offerNextDay = Effect.fn(function* (
  senders: ChoiceSenders,
  storage: DurableObjectStorage
) {
  const sql = yield* SqliteClient,
    now = yield* Clock.currentTimeMillis;

  const guarded = protectConsentStatement({
    subject: ConsentSubject.Owner({ column: "u.id" }),
    requirement: "active",
    statement: {
      sql: "SELECT o.user_id,(EXISTS(SELECT 1 FROM gmail_forwarding_confirmations g WHERE g.user_id=o.user_id) OR EXISTS(SELECT 1 FROM forwarded_email_receipts r WHERE r.user_id=o.user_id AND r.admission='automatic')) AS automatic FROM onboarding_activations o JOIN users u ON u.id=o.user_id WHERE o.next_offer IS NULL AND o.next_offer_ms<=? AND NOT EXISTS(SELECT 1 FROM erasure_requests) ",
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
