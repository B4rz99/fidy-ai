import { DateTime, Option, Schema } from "effect";
import { type CapturedInterpretationContext } from "~/core/interpretation-evidence/contract";
import { type ModelSafeText, readModelSafeText, toModelSafeText } from "~/core/ingestion/contract";
import { TransactionExtraction } from "~/core/transactions/contract";
import { generatedFormats } from "./catalog.generated";
import {
  type EmailDocument,
  type EmailText,
  normalizeDocumentText,
  parseEmailDocument,
} from "./document";
import {
  type FormatInterpretation,
  FormatReading,
  type NotificationEmailFormat,
} from "./format-definition";
import type { EmailInterpretationReviewReason } from "~/core/ingestion/contract";
import { NotificationEmailInterpretation } from "~/shell/ingestion/contract";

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

export type RenderableEmail = Readonly<{
  subject: Option.Option<string>;
  text: Option.Option<string>;
  html: Option.Option<string>;
  receivedAt: DateTime.Utc;
}>;

type InterpretationInput = Readonly<{
  email: RenderableEmail;
  context: CapturedInterpretationContext;
}>;

type Claim = Readonly<{
  format: NotificationEmailFormat;
  interpretation: Option.Option<FormatInterpretation>;
}>;

const needsReview = (reason: EmailInterpretationReviewReason): NotificationEmailInterpretation =>
  NotificationEmailInterpretation.NeedsReview({ reason });

const modelSafeDescription = (input: InterpretationInput, document: EmailDocument): ModelSafeText =>
  toModelSafeText([...Option.toArray(input.email.subject), document.text.readable].join(" "));

const interpreted = (
  {
    format,
    interpretation,
  }: Readonly<{ format: NotificationEmailFormat; interpretation: FormatInterpretation }>,
  document: EmailDocument,
  input: InterpretationInput
): NotificationEmailInterpretation => {
  const extraction = Schema.decodeOption(TransactionExtraction)({
    money: { amount: interpretation.amount, currency: interpretation.currency },
    direction: "outflow",
    occurredAt: DateTime.formatIso(interpretation.occurredAt),
    ...Option.match(interpretation.counterparty, {
      onNone: () => ({}),
      onSome: (counterparty) => ({ counterparty }),
    }),
  });

  return Option.match(extraction, {
    onNone: () => needsReview("invalid-format"),
    onSome: (value) =>
      NotificationEmailInterpretation.Interpreted({
        extraction: value,
        evidence: {
          formatId: format.id,
          revision: format.revision,
          currencyBasis: interpretation.currencyBasis,
          accountHints: interpretation.accountHints,
        },
        description: modelSafeDescription(input, document),
      }),
  });
};

const modelSafe = (text: EmailText): EmailText => {
  const readable = readModelSafeText(toModelSafeText(text.readable));

  return { normalized: readable.toLowerCase(), readable };
};

const modelSafeDocument = (document: EmailDocument): EmailDocument => ({
  text: modelSafe(document.text),
  rows: document.rows.map((row) => ({ label: modelSafe(row.label), value: modelSafe(row.value) })),
});

const claimsOf = (
  document: EmailDocument,
  context: CapturedInterpretationContext
): ReadonlyArray<Claim> =>
  candidatesFor(document.text.normalized).flatMap((format) =>
    FormatReading.$match(format.read(document, context), {
      NotMine: () => [],
      Malformed: () => [{ format, interpretation: Option.none() }],
      Read: ({ interpretation }) => [{ format, interpretation: Option.some(interpretation) }],
    })
  );

const interpretDocument = (
  input: InterpretationInput,
  document: EmailDocument
): NotificationEmailInterpretation => {
  const claims = claimsOf(document, input.context);
  const [claim] = claims;

  if (claim === undefined) {
    return NotificationEmailInterpretation.Unrecognized({
      modelInput: {
        text: modelSafeDescription(input, document),
        receivedAt: input.email.receivedAt,
      },
    });
  }

  if (claims.length > 1) return needsReview("ambiguous-format");

  return Option.match(claim.interpretation, {
    onNone: () => needsReview("invalid-format"),
    onSome: (interpretation) =>
      interpreted({ format: claim.format, interpretation }, document, input),
  });
};

const plainTextHtml = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .split(/\r?\n/u)
    .join("<br>");

export const readNotificationEmail = (
  input: InterpretationInput
): NotificationEmailInterpretation => {
  const html = Option.orElse(input.email.html, () => Option.map(input.email.text, plainTextHtml));

  const document = Option.map(Option.flatMap(html, parseEmailDocument), modelSafeDocument);

  return Option.match(
    Option.filter(document, ({ text }) => text.normalized !== ""),
    {
      onNone: () => needsReview("unsupported-content"),
      onSome: (readable) => interpretDocument(input, readable),
    }
  );
};
