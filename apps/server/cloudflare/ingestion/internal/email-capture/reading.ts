import { PrivateObjectKey } from "../../../private-objects/contract";
import type {
  NotificationEmailInterpretationEvidence,
  NotificationEmailModelEvidence,
} from "../../../../src/shell/ingestion/contract";
import { Data, DateTime, Option, Schema } from "effect";
import { IanaTimeZone } from "../../../../src/core/_shared/context";
import { Sha256Digest } from "../../../../src/core/consent/contract";
import type {
  EmailReviewReason,
  ModelSafeText,
  ReviewDraft,
} from "../../../../src/core/ingestion/contract";
import type { CategoryId } from "../../../../src/core/categories/contract";
import type {
  TransactionExtraction,
  TransactionId,
} from "../../../../src/core/transactions/contract";
import { encodeMoneyAmount } from "../../../../src/core/_shared/money";

export const Receipt = Schema.Struct({
  id: Schema.String.check(Schema.isUUID()),
  object_key: PrivateObjectKey,
  delivery_digest: Sha256Digest,
  byte_length: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_048_576 })),
  received_at_ms: Schema.Int,
  expires_at_ms: Schema.Int,
  time_zone: IanaTimeZone,
  admission: Schema.Literals(["manual", "automatic"]),
});

export type Receipt = typeof Receipt.Type;

export type EmailEvidence =
  | NotificationEmailInterpretationEvidence
  | NotificationEmailModelEvidence;

export type EmailReading = Data.TaggedEnum<{
  Extracted: {
    readonly extraction: TransactionExtraction;
    readonly evidence: EmailEvidence;
    readonly description: ModelSafeText;
  };
  Unread: { readonly reason: EmailReviewReason };
}>;

export const EmailReading = Data.taggedEnum<EmailReading>();

export type EmailOutcome = Data.TaggedEnum<{
  Captured: {
    readonly extraction: TransactionExtraction;
    readonly evidence: EmailEvidence;
    readonly categoryId: CategoryId;
  };
  Duplicate: {
    readonly extraction: TransactionExtraction;
    readonly transactionId: TransactionId;
  };
  Uncategorized: { readonly extraction: TransactionExtraction };
  NeedsReview: { readonly reason: EmailReviewReason };
}>;

export const EmailOutcome = Data.taggedEnum<EmailOutcome>();

export const decideEmailOutcome = ({
  reading,
  prior,
  category,
}: Readonly<{
  reading: EmailReading;
  prior: Option.Option<TransactionId>;
  category: Option.Option<CategoryId>;
}>): EmailOutcome =>
  EmailReading.$match(reading, {
    Unread: ({ reason }) => EmailOutcome.NeedsReview({ reason }),
    Extracted: ({ extraction, evidence }) =>
      Option.match(prior, {
        onSome: (transactionId) => EmailOutcome.Duplicate({ extraction, transactionId }),
        onNone: () =>
          Option.match(category, {
            onNone: () => EmailOutcome.Uncategorized({ extraction }),
            onSome: (categoryId) => EmailOutcome.Captured({ extraction, evidence, categoryId }),
          }),
      }),
  });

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

export const reviewSuggestion = (extraction: TransactionExtraction): ReviewDraft => ({
  amount: encodeMoneyAmount(extraction.money.amount),
  currency: Option.some(extraction.money.currency),
  direction: Option.some(extraction.direction),
  counterparty: Option.match(extraction.counterparty, { onNone: () => "", onSome: (name) => name }),
  occurredAt: DateTime.formatIso(extraction.occurredAt),
  categoryId: Option.none(),
  userProvidedFields: [],
});
