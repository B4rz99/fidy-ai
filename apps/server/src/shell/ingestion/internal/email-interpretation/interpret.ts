import { DateTime, Effect, Option, Predicate, Schema } from "effect";
import { type CapturedInterpretationContext } from "~/core/interpretation-evidence/contract";
import type { RedactedEmailText } from "~/core/ingestion/contract";
import type { ReceivedEmailContent } from "~/shell/ingestion/internal/material";
import { TransactionExtraction } from "~/core/transactions/contract";
import { generatedFormats } from "./catalog.generated";
import {
  type EmailDocument,
  type EmailText,
  normalizeDocumentText,
  parseEmailDocument,
  readableDocumentText,
} from "./document";
import type { NotificationEmailFormat } from "./format-definition";
import { removeCompleteFinancialNumbers } from "./format-support";
import {
  type EmailInterpretationReviewReason,
  NotificationEmailInterpretation,
} from "~/shell/ingestion/contract";

const maximumCandidates = 8;

const escapeRegExp = (value: string): string => value.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");

type ValidatedCatalog = Readonly<{
  anchorFormats: ReadonlyMap<string, ReadonlyArray<NotificationEmailFormat>>;
  matcher: RegExp;
}>;

const assertUniqueFormatId = (format: NotificationEmailFormat, ids: Set<string>): void => {
  if (ids.has(format.id)) {
    throw new Error("Invalid generated notification format id");
  }
};

const assertUniqueRevision = (format: NotificationEmailFormat, revisions: Set<string>): void => {
  if (revisions.has(format.revision)) {
    throw new Error("Invalid generated notification format revision");
  }
};

const validateIdentity = (
  format: NotificationEmailFormat,
  ids: Set<string>,
  revisions: Set<string>
): void => {
  assertUniqueFormatId(format, ids);
  assertUniqueRevision(format, revisions);
  ids.add(format.id);
  revisions.add(format.revision);
};

const validatedCatalog = ((): ValidatedCatalog => {
  const ids = new Set<string>();
  const revisions = new Set<string>();
  const anchorFormats = new Map<string, Array<NotificationEmailFormat>>();

  for (const format of generatedFormats) {
    validateIdentity(format, ids, revisions);

    for (const rawAnchor of format.routingAnchors) {
      const anchor = normalizeDocumentText(rawAnchor);

      if (anchor.length < 4) {
        throw new Error("Notification format routing anchors must be specific");
      }

      const formats = anchorFormats.get(anchor) ?? [];
      formats.push(format);
      anchorFormats.set(anchor, formats);
    }
  }

  const anchors = [...anchorFormats.keys()].sort((left, right) => right.length - left.length);

  return {
    anchorFormats,
    matcher: new RegExp(anchors.map(escapeRegExp).join("|"), "gu"),
  };
})();

const candidatesFor = (text: string): ReadonlyArray<NotificationEmailFormat> => {
  const candidates = new Set<NotificationEmailFormat>();

  for (const match of text.matchAll(validatedCatalog.matcher)) {
    const anchor = match[0];

    const formats = validatedCatalog.anchorFormats.get(anchor);

    if (formats === undefined) throw new Error(`Unknown email format anchor: ${anchor}`);

    for (const format of formats) candidates.add(format);

    if (candidates.size > maximumCandidates) break;
  }

  return [...candidates];
};

type InterpretationInput = Readonly<{
  content: ReceivedEmailContent;
  context: CapturedInterpretationContext;
}>;

const needsReview = (reason: EmailInterpretationReviewReason): NotificationEmailInterpretation =>
  NotificationEmailInterpretation.NeedsReview({ reason });

const selectCandidate = (
  candidates: ReadonlyArray<NotificationEmailFormat>
): NotificationEmailFormat | EmailInterpretationReviewReason => {
  const [candidate, ...others] = candidates;

  return candidate !== undefined && others.length === 0 ? candidate : "ambiguous-format";
};

const redactedDescription = (
  input: InterpretationInput,
  document: EmailDocument
): RedactedEmailText =>
  removeCompleteFinancialNumbers(
    `${readableDocumentText(input.content.subject)}\n${document.text.readable}`
  );

const finalizeInterpretation = (
  format: NotificationEmailFormat,
  document: EmailDocument,
  input: InterpretationInput
): NotificationEmailInterpretation => {
  const interpreted = format.interpret(document, input.context);

  if (Option.isNone(interpreted)) {
    return needsReview("invalid-format");
  }

  const extraction = Schema.decodeOption(TransactionExtraction)({
    money: { amount: interpreted.value.amount, currency: interpreted.value.currency },
    direction: "outflow",
    occurredAt: DateTime.formatIso(interpreted.value.occurredAt),
    ...Option.match(interpreted.value.counterparty, {
      onNone: () => ({}),
      onSome: (counterparty) => ({ counterparty }),
    }),
  });

  if (Option.isNone(extraction)) {
    return needsReview("invalid-format");
  }

  return NotificationEmailInterpretation.Interpreted({
    extraction: extraction.value,
    evidence: {
      formatId: format.id,
      revision: format.revision,
      currencyBasis: interpreted.value.currencyBasis,
      accountHints: interpreted.value.accountHints,
    },
    description: redactedDescription(input, document),
  });
};

const redactedText = (text: EmailText): EmailText => ({
  normalized: removeCompleteFinancialNumbers(text.normalized),
  readable: removeCompleteFinancialNumbers(text.readable),
});

const withoutCompleteFinancialNumbers = (document: EmailDocument): EmailDocument => ({
  text: redactedText(document.text),
  rows: document.rows.map((row) => ({
    label: redactedText(row.label),
    value: redactedText(row.value),
  })),
});

const unrecognized = (
  input: InterpretationInput,
  document: EmailDocument
): NotificationEmailInterpretation =>
  NotificationEmailInterpretation.Unrecognized({
    modelInput: {
      text: redactedDescription(input, document),
      receivedAt: input.content.createdAt,
    },
  });

const interpretDocument = (
  input: InterpretationInput,
  document: EmailDocument
): NotificationEmailInterpretation => {
  const candidates = candidatesFor(document.text.normalized);

  if (!candidates.some((format) => format.recognize(document))) {
    return unrecognized(input, document);
  }

  const candidate = selectCandidate(candidates);

  return Predicate.isString(candidate)
    ? needsReview(candidate)
    : finalizeInterpretation(candidate, document, input);
};

const plainTextHtml = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .split(/\r?\n/u)
    .join("<br>");

const renderedHtml = (content: ReceivedEmailContent): Option.Option<string> =>
  Option.orElse(content.html, () => Option.map(content.text, plainTextHtml));

const interpret = (input: InterpretationInput): NotificationEmailInterpretation => {
  const html = renderedHtml(input.content);

  if (Option.isNone(html)) {
    return needsReview("unsupported-content");
  }

  const document = Option.map(parseEmailDocument(html.value), withoutCompleteFinancialNumbers);

  return Option.isNone(document) || document.value.text.normalized === ""
    ? needsReview("unsupported-content")
    : interpretDocument(input, document.value);
};

export const interpretNotificationEmail = Effect.fn("interpretNotificationEmail")(function (
  input: InterpretationInput
): Effect.Effect<NotificationEmailInterpretation> {
  return Effect.sync(() => interpret(input));
});
