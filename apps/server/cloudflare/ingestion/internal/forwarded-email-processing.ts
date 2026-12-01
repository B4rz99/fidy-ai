import { PrivateObjectKey } from "../../private-objects/contract";
import type {
  NotificationEmailInterpretationEvidence,
  NotificationEmailModelEvidence,
  NotificationEmailModelInput,
  NotificationEmailModelOutcome,
  NotificationEmailOutcome,
} from "../../../src/shell/ingestion/contract";
import { Data, DateTime, Effect, Option, Predicate, Schema } from "effect";
import type PostalMime from "postal-mime";
import {
  type EmailRawSampleReviewReason,
  ReceivedEmailId,
  type RedactedEmailText,
} from "../../../src/core/ingestion/contract";
import type { CategoryId } from "../../../src/core/categories/contract";
import type { TransactionExtraction } from "../../../src/core/transactions/contract";
import { CapturedInterpretationContext } from "../../../src/core/interpretation-evidence/contract";
import { encodeMoneyAmount } from "../../../src/core/_shared/money";
import { interpretNotificationEmail } from "../../../src/shell/ingestion/operations";

const maximumTimeZoneCharacters = 128;

export const Receipt = Schema.Struct({
  id: Schema.String.check(Schema.isUUID()),
  object_key: PrivateObjectKey,
  delivery_digest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  byte_length: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_048_576 })),
  received_at_ms: Schema.Int,
  expires_at_ms: Schema.Int,
  time_zone: Schema.String.check(Schema.isBetweenLength(1, maximumTimeZoneCharacters)),
  admission: Schema.Literals(["manual", "automatic"]),
});

type Receipt = typeof Receipt.Type;

type SettledEmailOutcome = Data.TaggedEnum<{
  Captured: {
    readonly extraction: TransactionExtraction;
    readonly evidence: NotificationEmailInterpretationEvidence | NotificationEmailModelEvidence;
    readonly categoryId: CategoryId;
  };
  NeedsReview: { readonly reason: EmailRawSampleReviewReason };
}>;

const SettledEmailOutcome = Data.taggedEnum<SettledEmailOutcome>();

export type EmailDecision = Readonly<{ outcome: SettledEmailOutcome; retainSample: boolean }>;

export type RecordedEmailOutcome = Data.TaggedEnum<{
  Captured: { readonly extraction: TransactionExtraction; readonly categoryId: CategoryId };
  Duplicate: { readonly extraction: TransactionExtraction };
  NeedsReview: { readonly reason: EmailRawSampleReviewReason };
}>;

export const RecordedEmailOutcome = Data.taggedEnum<RecordedEmailOutcome>();

const minuteMs = 60_000;

export const captureFingerprint = (extraction: TransactionExtraction): string =>
  JSON.stringify([
    extraction.direction,
    extraction.money.currency,
    encodeMoneyAmount(extraction.money.amount),
    Math.floor(DateTime.toEpochMillis(extraction.occurredAt) / minuteMs),
    Option.getOrNull(
      Option.map(extraction.counterparty, (name) =>
        name.toLowerCase().replaceAll(/\s+/gu, " ").trim()
      )
    ),
  ]);

export type ModelExtraction<Requirements> = (
  input: Readonly<{ modelInput: NotificationEmailModelInput; timeZone: string }>
) => Effect.Effect<NotificationEmailModelOutcome, never, Requirements>;

export type CategorizationInput = Readonly<{
  extraction: TransactionExtraction;
  description: RedactedEmailText;
}>;

type CaptureCategorization<Requirements, Failure> = (
  input: CategorizationInput
) => Effect.Effect<Option.Option<CategoryId>, Failure, Requirements>;

type CategorizableOutcome =
  | Data.TaggedEnum.Value<NotificationEmailOutcome, "Interpreted" | "NeedsReview">
  | NotificationEmailModelOutcome;

const categorizeOutcome = <Requirements, Failure>(
  outcome: CategorizableOutcome,
  description: RedactedEmailText,
  categorize: CaptureCategorization<Requirements, Failure>
): Effect.Effect<SettledEmailOutcome, Failure, Requirements> =>
  Predicate.isTagged(outcome, "NeedsReview")
    ? Effect.succeed(SettledEmailOutcome.NeedsReview({ reason: outcome.reason }))
    : categorize({ extraction: outcome.extraction, description }).pipe(
        Effect.map(
          Option.match({
            onNone: () => SettledEmailOutcome.NeedsReview({ reason: "category-uncertain" }),
            onSome: (categoryId) =>
              SettledEmailOutcome.Captured({
                extraction: outcome.extraction,
                evidence: outcome.evidence,
                categoryId,
              }),
          })
        )
      );

const maximumTagCount = 9999;

const structuralTags = ["table", "tr", "td", "p", "span", "div"] as const;

export const anonymizeStructure = (markup: Option.Option<string>): string => {
  const counts: Record<(typeof structuralTags)[number], number> = {
    table: 0,
    tr: 0,
    td: 0,
    p: 0,
    span: 0,
    div: 0,
  };

  for (const match of Option.toArray(markup).flatMap((html) => [
    ...html.matchAll(/<([a-z]+)(?=[\s/>])/giu),
  ])) {
    const tag = match[1]?.toLowerCase();

    for (const allowed of structuralTags) {
      if (tag === allowed) counts[allowed] = Math.min(maximumTagCount, counts[allowed] + 1);
    }
  }

  return JSON.stringify(counts);
};

export const decideEmail = <Requirements, Failure>({
  parsed,
  receipt,
  extract,
  categorize,
}: {
  parsed: Awaited<ReturnType<typeof PostalMime.parse>>;
  receipt: Receipt;
  extract: ModelExtraction<Requirements>;
  categorize: CaptureCategorization<Requirements, Failure>;
}): Effect.Effect<EmailDecision, Schema.SchemaError | Failure, Requirements> =>
  Effect.gen(function* () {
    const content = {
      receivedEmailId: ReceivedEmailId.make(receipt.id),
      from: parsed.from?.address ?? "",
      to: (parsed.to ?? []).map((recipient) => recipient.address ?? ""),
      subject: parsed.subject ?? "",
      ...Option.match(Option.fromUndefinedOr(parsed.text), {
        onNone: () => ({}),
        onSome: (text) => ({ text }),
      }),
      ...Option.match(Option.fromUndefinedOr(parsed.html), {
        onNone: () => ({}),
        onSome: (html) => ({ html }),
      }),
      inlineImages: [],
      createdAt: DateTime.formatIso(DateTime.makeUnsafe(receipt.received_at_ms)),
    };

    const outcome = yield* interpretNotificationEmail({
      content,
      context: yield* Schema.decodeEffect(CapturedInterpretationContext)({
        serviceMarket: "CO",
        locale: "es-CO",
        timeZone: receipt.time_zone,
      }),
    });

    if (Predicate.isTagged(outcome, "NeedsReview")) {
      return {
        outcome: SettledEmailOutcome.NeedsReview({ reason: outcome.reason }),
        retainSample: false,
      };
    }

    if (Predicate.isTagged(outcome, "Interpreted")) {
      return {
        outcome: yield* categorizeOutcome(outcome, outcome.description, categorize),
        retainSample: true,
      };
    }

    const extracted = yield* extract({
      modelInput: outcome.modelInput,
      timeZone: receipt.time_zone,
    });

    return {
      outcome: yield* categorizeOutcome(extracted, outcome.modelInput.text, categorize),
      retainSample: true,
    };
  });
