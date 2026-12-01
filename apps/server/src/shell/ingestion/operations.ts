import { readWhatsAppStatementMedia as readStatementMedia } from "~/shell/ingestion/internal/whatsapp-media";
import { type StatementSourceFormat, maximumStatementBytes } from "~/core/ingestion/contract";
import { Array as Arr, Effect, Option, Predicate, Schema } from "effect";
import { encodeMoneyAmount } from "~/core/_shared/money";
import type { Category, CategoryId } from "~/core/categories/contract";
import type { RedactedEmailText } from "~/core/ingestion/contract";

import type { CapturedInterpretationContext } from "~/core/interpretation-evidence/contract";
import { ReceivedEmailContent } from "~/shell/ingestion/internal/material";
import { TransactionExtraction } from "~/core/transactions/contract";
import {
  type HostedInferenceError,
  type HostedInferenceService,
  approvedOpenAiModel,
} from "~/shell/hosted-inference/contract";
import {
  NotificationEmailCategoryOutput,
  type NotificationEmailModelInput,
  NotificationEmailModelOutcome,
  NotificationEmailModelOutput,
  NotificationEmailOutcome,
  type ParsedStatement,
  StatementParseFailed,
  StatementParseFailureReason,
  notificationEmailModelRevision,
} from "./contract";
import { interpretNotificationEmail as interpretDecodedEmail } from "~/shell/ingestion/internal/email-interpretation/interpret";

import { verifyEmailAuthentication as verifyAuthentication } from "~/shell/ingestion/internal/dkim-verification";

export const verifyEmailAuthentication: typeof verifyAuthentication = (input) =>
  verifyAuthentication(input);

export const readWhatsAppStatementMedia: typeof readStatementMedia = (input) =>
  readStatementMedia(input);

const zipFirstByte = 0x50;

const zipSecondByte = 0x4b;

const unsupportedSignatures = ["JVBERg==", "iVBORw==", "/9j/", "R0lGOA==", "Qk0=", "UklGRg=="].map(
  (signature) => Uint8Array.fromBase64(signature)
);

const protectedOfficeSignature = Uint8Array.fromBase64("0M8R4KGxGuE=");

const startsWith = (bytes: Uint8Array, signature: Uint8Array): boolean =>
  signature.every((value, index) => bytes[index] === value);

export const knownUnsupportedStatementBytes = (bytes: Uint8Array): boolean =>
  unsupportedSignatures.some((signature) => startsWith(bytes, signature)) ||
  startsWith(bytes, protectedOfficeSignature);

export const statementSourceFormat = (bytes: Uint8Array): StatementSourceFormat =>
  bytes.slice(0, 2).join(",") === `${zipFirstByte},${zipSecondByte}` ? "xlsx" : "csv";

const statementParseFailure = (failure: unknown): StatementParseFailed =>
  Predicate.isTagged(failure, "StatementParseFailed") &&
  Predicate.hasProperty(failure, "safeReason") &&
  Schema.is(StatementParseFailureReason)(failure.safeReason)
    ? new StatementParseFailed({ safeReason: failure.safeReason })
    : new StatementParseFailed({ safeReason: "malformed-file" });

export const parseStatementFile = (
  bytes: Uint8Array
): Effect.Effect<ParsedStatement, StatementParseFailed> =>
  Effect.gen(function* () {
    yield* Effect.try({
      try: () => {
        if (bytes.length === 0) throw new StatementParseFailed({ safeReason: "malformed-file" });

        if (bytes.length > maximumStatementBytes) {
          throw new StatementParseFailed({ safeReason: "resource-limit" });
        }

        if (knownUnsupportedStatementBytes(bytes)) {
          throw new StatementParseFailed({ safeReason: "unsupported-format" });
        }
      },
      catch: statementParseFailure,
    });

    const parser = yield* Effect.tryPromise(() => import("~/shell/ingestion/internal/parser")).pipe(
      Effect.orDie
    );

    return yield* Effect.try({
      try: () => {
        const parsed =
          statementSourceFormat(bytes) === "xlsx"
            ? parser.parseXlsx(bytes)
            : parser.parseCsv(bytes);

        return { sourceFormat: parsed.sourceFormat, headers: parsed.headers, rows: parsed.rows };
      },
      catch: statementParseFailure,
    });
  });

const modelReview = NotificationEmailModelOutcome.NeedsReview({ reason: "model-uncertain" });

const decodeModelOutput = (
  output: typeof NotificationEmailModelOutput.Type
): NotificationEmailModelOutcome => {
  if (output.confidence === "uncertain") return modelReview;

  const facts = {
    money: { amount: output.amount, currency: output.currency },
    direction: output.direction,
    occurredAt: output.occurredAt,
  };

  const extraction = Schema.decodeUnknownOption(TransactionExtraction)(
    output.counterparty === null ? facts : { ...facts, counterparty: output.counterparty }
  );

  return Option.match(extraction, {
    onNone: () => modelReview,
    onSome: (value) =>
      NotificationEmailModelOutcome.ModelExtracted({
        extraction: value,
        evidence: {
          extractor: "hosted-model",
          model: approvedOpenAiModel,
          revision: notificationEmailModelRevision,
        },
      }),
  });
};

export const extractNotificationEmail = <Requirements>(
  input: Readonly<{
    modelInput: NotificationEmailModelInput;
    timeZone: string;
    inference: Effect.Effect<HostedInferenceService<Requirements>, HostedInferenceError>;
  }>
): Effect.Effect<NotificationEmailModelOutcome, never, Requirements> =>
  input.inference.pipe(
    Effect.flatMap((service) =>
      service.prepareStructured({
        purpose: "notification-email-extraction",
        context: {
          email: input.modelInput.text,
          receivedAt: input.modelInput.receivedAt,
          timeZone: input.timeZone,
        },
        outputSchema: NotificationEmailModelOutput,
      })
    ),
    Effect.flatMap((prepared) => prepared.execute),
    Effect.map(decodeModelOutput),
    Effect.tapError(Effect.logDebug),
    Effect.catchTag("HostedInferenceError", () => Effect.succeed(modelReview))
  );

const chosenCategory = (
  output: typeof NotificationEmailCategoryOutput.Type,
  categories: ReadonlyArray<Category>
): Option.Option<CategoryId> =>
  output.confidence === "uncertain"
    ? Option.none()
    : Option.map(
        Arr.findFirst(categories, (category) => category.label === output.category),
        (category) => category.id
      );

export const categorizeNotificationEmail = <Requirements>(
  input: Readonly<{
    extraction: TransactionExtraction;
    description: RedactedEmailText;
    categories: ReadonlyArray<Category>;
    inference: Effect.Effect<HostedInferenceService<Requirements>, HostedInferenceError>;
  }>
): Effect.Effect<Option.Option<CategoryId>, never, Requirements> =>
  input.inference.pipe(
    Effect.flatMap((service) =>
      service.prepareStructured({
        purpose: "notification-email-categorization",
        context: {
          counterparty: input.extraction.counterparty,
          amount: encodeMoneyAmount(input.extraction.money.amount),
          currency: input.extraction.money.currency,
          description: input.description,
          categories: input.categories.map((category) => category.label),
        },
        outputSchema: NotificationEmailCategoryOutput,
      })
    ),
    Effect.flatMap((prepared) => prepared.execute),
    Effect.map((output) => chosenCategory(output, input.categories)),
    Effect.tapError(Effect.logDebug),
    Effect.catchTag("HostedInferenceError", () => Effect.succeedNone)
  );

export const interpretNotificationEmail = (
  input: Readonly<{
    content: unknown;
    context: CapturedInterpretationContext;
  }>
): Effect.Effect<NotificationEmailOutcome> =>
  Effect.gen(function* () {
    const content = Schema.decodeUnknownOption(ReceivedEmailContent)(input.content);

    if (Option.isNone(content)) {
      return NotificationEmailOutcome.NeedsReview({ reason: "canonical-validation-failed" });
    }

    return yield* interpretDecodedEmail({ content: content.value, context: input.context });
  });
