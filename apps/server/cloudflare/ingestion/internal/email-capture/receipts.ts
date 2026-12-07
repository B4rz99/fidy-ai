import { TransactionId } from "../../../../src/core/transactions/contract";
import { CreateTransactionResponse } from "../../../../src/shell/transactions/contract";
import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Clock, type Data, DateTime, Effect, Option, Schema } from "effect";
import { UserContext, type UserId } from "../../../../src/core/identity/contract";
import type { CategoryId } from "../../../../src/core/categories/contract";
import {
  type EmailReviewReason,
  NeedsReviewItemId,
  type ReviewDraft,
  freeForwardedEmailCap,
} from "../../../../src/core/ingestion/contract";
import { allowancePeriod } from "../../../../src/core/quotas/operations";
import { activeProUserCondition } from "../../../../src/shell/access-tier/operations";
import { ConsentSubject } from "../../../../src/shell/consent/contract";
import { protectConsentStatement } from "../../../../src/shell/consent/operations";
import { allowanceConsumptionCount } from "../../../quotas/operations";
import { newId } from "../../../secret-material/operations";
import { prepareSourcedCapture } from "../../../transactions/operations";
import { Notice } from "../../../../src/core/notices/contract";
import { stageNotice } from "../../../whatsapp/operations";
import { stageManualForwardOutcome } from "./notices";
import {
  EmailOutcome,
  EmailReading,
  Receipt,
  captureFingerprint,
  decideEmailOutcome,
  reviewSuggestion,
} from "./reading";
import { reviewDraftJson } from "../review-store";

export const findAddressTimeZone = Effect.fn(function* (user: UserId, id: string, part: string) {
  const sql = yield* SqliteClient;

  const authority = protectConsentStatement({
    subject: ConsentSubject.User({ userId: user }),
    requirement: "active",
    statement: {
      sql: "SELECT u.time_zone FROM forwarding_addresses a JOIN users u ON u.id=a.user_id WHERE a.user_id=? AND a.id=? AND a.local_part=? AND NOT EXISTS(SELECT 1 FROM erasure_requests WHERE user_id=u.id)",
      params: [user, id, part],
    },
  });

  const [row] = yield* sql.unsafe(authority.sql, authority.params);

  return Schema.decodeUnknownOption(Schema.Struct({ time_zone: UserContext.fields.timeZone }))(row);
});

export const activateEmail = Effect.fn(function* (user: UserId, id: string, current: number) {
  const sql = yield* SqliteClient;

  const pro = activeProUserCondition({ userId: user, nowEpochMs: current }),
    used = allowanceConsumptionCount({ userId: user, current, allowance: "forwarded_email" });

  const [raw] = yield* sql.unsafe(`SELECT ${pro.sql} AS pro,(${used.sql}) AS used`, [
    ...pro.params,
    ...used.params,
  ]);

  const stats = yield* Schema.decodeUnknownEffect(
    Schema.Struct({ pro: Schema.Int, used: Schema.Int })
  )(raw);

  const units = stats.pro === 1 ? 0 : 1;

  if (units === 1 && stats.used >= freeForwardedEmailCap) {
    yield* sql`UPDATE forwarded_email_receipts SET state='queued',deferred_checked_at_ms=${current} WHERE user_id=${user} AND id=${id}`;

    return;
  }

  const period = DateTime.toEpochMillis(allowancePeriod(DateTime.makeUnsafe(current)).startsAt);
  yield* sql`INSERT INTO commercial_allowance_consumptions VALUES(${user},'forwarded_email',${id},${period},${current},${units}) ON CONFLICT DO NOTHING`;
  yield* sql`UPDATE forwarded_email_receipts SET state='queued',deferred_checked_at_ms=NULL WHERE user_id=${user} AND id=${id}`;
});

export const findLiveReceipt = Effect.fn(function* (user: UserId, id: string, current: number) {
  const sql = yield* SqliteClient;

  const authority = protectConsentStatement({
    subject: ConsentSubject.User({ userId: user }),
    requirement: "granted",
    statement: {
      sql: "SELECT * FROM forwarded_email_receipts WHERE id=? AND user_id=? AND expires_at_ms>? AND state='queued' AND outcome IS NULL AND deferred_checked_at_ms IS NULL AND EXISTS(SELECT 1 FROM commercial_allowance_consumptions WHERE user_id=? AND allowance='forwarded_email' AND identity=?) AND NOT EXISTS(SELECT 1 FROM erasure_requests WHERE user_id=?)",
      params: [id, user, current, user, id, user],
    },
  });

  const [raw] = yield* sql.unsafe(authority.sql, authority.params);

  return raw === undefined
    ? Option.none()
    : Option.some(yield* Schema.decodeUnknownEffect(Receipt)(raw));
});

export const findPriorCapture = Effect.fn(function* (user: UserId, reading: EmailReading) {
  if (!EmailReading.$is("Extracted")(reading)) return Option.none<TransactionId>();
  const sql = yield* SqliteClient;

  const [original] =
    yield* sql`SELECT outcome_transaction_id AS id FROM forwarded_email_receipts WHERE user_id=${user} AND capture_fingerprint=${captureFingerprint(reading.extraction)}`;

  return yield* Schema.decodeUnknownEffect(
    Schema.OptionFromUndefinedOr(Schema.Struct({ id: TransactionId }))
  )(original).pipe(Effect.map(Option.map(({ id }) => id)));
});

type EmailReview = Readonly<{ reason: EmailReviewReason; suggestion: Option.Option<ReviewDraft> }>;

const reviewEmail = Effect.fn(function* (
  { user, receipt, current }: Readonly<{ user: UserId; receipt: Receipt; current: number }>,
  { reason, suggestion }: EmailReview
) {
  const sql = yield* SqliteClient;
  const review = NeedsReviewItemId.make(newId());

  const suggestions = yield* Option.match(suggestion, {
    onNone: () => Effect.succeed(null),
    onSome: (draft) => Schema.encodeEffect(reviewDraftJson)(draft),
  });

  yield* sql`INSERT INTO ingestion_review_items(id,user_id,source_kind,email_receipt_id,reason,created_at_ms,evidence_expires_at_ms,service_market,locale,time_zone,suggestions_json) VALUES(${review},${user},'email',${receipt.id},${reason},${current},${receipt.expires_at_ms},'CO','es-CO',${receipt.time_zone},${suggestions})`;
  yield* sql`UPDATE forwarded_email_receipts SET outcome='needs-review',outcome_review_id=${review} WHERE id=${receipt.id}`;

  return review;
});

const captureEmail = Effect.fn(function* (
  { user, receipt, current }: Readonly<{ user: UserId; receipt: Receipt; current: number }>,
  outcome: Data.TaggedEnum.Value<EmailOutcome, "Captured">
) {
  const sql = yield* SqliteClient;

  const context = yield* Schema.decodeEffect(UserContext)({
    serviceMarket: "CO",
    locale: "es-CO",
    timeZone: receipt.time_zone,
  });

  const plan = yield* prepareSourcedCapture(
    { ...outcome.extraction, notes: Option.none(), categoryId: Option.some(outcome.categoryId) },
    { userId: user, current },
    {
      kind: "notification-email",
      context,
      revision: outcome.evidence.revision,
      receiptId: receipt.id,
      sha256: receipt.delivery_digest,
      format: "notification-email",
      interpretation: yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(
        outcome.evidence
      ),
    }
  );

  const response = yield* plan.commit;

  const { data } = yield* Schema.decodeEffect(Schema.toCodecJson(CreateTransactionResponse))(
    response.body
  );

  yield* sql`UPDATE forwarded_email_receipts SET outcome='accepted',outcome_transaction_id=${data.id},capture_fingerprint=${captureFingerprint(outcome.extraction)} WHERE id=${receipt.id}`;
});

export type EmailSettlement = Readonly<{
  reading: EmailReading;
  category: Option.Option<CategoryId>;
  sample: Option.Option<string>;
}>;

const writeEmailOutcome = Effect.fn(function* (
  recorded: Readonly<{ user: UserId; receipt: Receipt; current: number }>,
  outcome: EmailOutcome
) {
  const sql = yield* SqliteClient;

  return yield* EmailOutcome.$match(outcome, {
    NeedsReview: ({ reason }) =>
      reviewEmail(recorded, { reason, suggestion: Option.none() }).pipe(Effect.asSome),
    Uncategorized: ({ extraction }) =>
      reviewEmail(recorded, {
        reason: "category-uncertain",
        suggestion: Option.some(reviewSuggestion(extraction)),
      }).pipe(Effect.asSome),
    Duplicate: ({ transactionId }) =>
      sql`UPDATE forwarded_email_receipts SET outcome='duplicate',outcome_transaction_id=${transactionId} WHERE id=${recorded.receipt.id}`.pipe(
        Effect.as(Option.none())
      ),
    Captured: (captured) => captureEmail(recorded, captured).pipe(Effect.as(Option.none())),
  });
});

const announceEmailOutcome = Effect.fn(function* (
  owner: Readonly<{ user: UserId; receipt: Receipt; storage: DurableObjectStorage }>,
  outcome: EmailOutcome,
  reviewItem: Option.Option<NeedsReviewItemId>
) {
  if (owner.receipt.admission === "manual") {
    yield* stageManualForwardOutcome({
      user: owner.user,
      receipt: owner.receipt.id,
      outcome,
      storage: owner.storage,
    });
  }

  if (owner.receipt.admission === "automatic" && Option.isSome(reviewItem)) {
    yield* stageNotice(
      owner.user,
      Notice.cases.CaptureNeedsReview.make({ item: reviewItem.value }),
      owner.storage
    );
  }
});

export const settleEmail = Effect.fn(function* (
  owner: Readonly<{ user: UserId; receipt: Receipt; storage: DurableObjectStorage }>,
  settlement: EmailSettlement
) {
  const sql = yield* SqliteClient;
  const current = yield* Clock.currentTimeMillis;
  const { user, receipt } = owner;
  const exact = yield* findLiveReceipt(user, receipt.id, current);

  if (
    Option.isNone(exact) ||
    exact.value.object_key !== receipt.object_key ||
    exact.value.delivery_digest !== receipt.delivery_digest ||
    exact.value.expires_at_ms !== receipt.expires_at_ms
  ) {
    return Option.none<EmailOutcome>();
  }

  const outcome =
    EmailReading.$is("Extracted")(settlement.reading) &&
    DateTime.toEpochMillis(settlement.reading.extraction.occurredAt) > current
      ? EmailOutcome.NeedsReview({ reason: "canonical-validation-failed" })
      : decideEmailOutcome({
          reading: settlement.reading,
          prior: yield* findPriorCapture(user, settlement.reading),
          category: settlement.category,
        });

  const reviewItem = yield* writeEmailOutcome({ user, receipt, current }, outcome);

  yield* Effect.forEach(
    Option.toArray(settlement.sample),
    (structure) =>
      sql`INSERT INTO ingest_sample_candidates(id,user_id,receipt_id,source_format,source_provider,parser_revision,anonymization_revision,structure,expires_at_ms,service_market) VALUES(${newId()},${user},${receipt.id},'notification-email','cloudflare-email','cloudflare-mime-v1','structural-tags-v1',${structure},${receipt.expires_at_ms},'CO')`,
    { discard: true }
  );

  yield* announceEmailOutcome(owner, outcome, reviewItem);

  return Option.some(outcome);
});

export const recordInterruptedEmail = Effect.fn(function* (
  user: UserId,
  receipt: string,
  current: number
) {
  const sql = yield* SqliteClient;
  yield* sql`INSERT INTO ingestion_review_items(id,user_id,source_kind,email_receipt_id,reason,created_at_ms,evidence_expires_at_ms,service_market,locale,time_zone) SELECT ${newId()},user_id,'email',id,'processing-interrupted',${current},expires_at_ms,'CO','es-CO',time_zone FROM forwarded_email_receipts WHERE id=${receipt} AND user_id=${user} AND outcome IS NULL AND NOT EXISTS(SELECT 1 FROM erasure_requests WHERE user_id=${user}) ON CONFLICT(email_receipt_id) DO NOTHING`;
  yield* sql`UPDATE forwarded_email_receipts SET outcome='needs-review',outcome_review_id=(SELECT id FROM ingestion_review_items WHERE email_receipt_id=${receipt}) WHERE id=${receipt} AND outcome IS NULL AND EXISTS(SELECT 1 FROM ingestion_review_items WHERE email_receipt_id=${receipt})`;
});
