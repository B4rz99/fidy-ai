import { UtcTimestamp } from "~/core/_shared/time";
import { InterpretationRevision } from "~/core/interpretation-evidence/contract";
import { Data, type DateTime, Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api";
import {
  EmailForwardingAddress,
  EmailForwardingStatus,
  type EmailModelReviewReason,
  NeedsReviewItem,
  NeedsReviewItemId,
  NeedsReviewStatus,
  NotificationEmailInterpretationReviewReason,
  type ParsedStatementRow,
  type RedactedEmailText,
  ReviewCommand,
  ReviewDetail,
  ReviewEditResult,
  ReviewWorkspace,
  ReviewWorkspaceQuery,
  type StatementSourceFormat,
  StatementSubmission,
  StatementSubmissionId,
  SubmitForExtractionInput,
  maximumStatementBytes,
  reviewPageSize,
} from "~/core/ingestion/contract";

import {
  NotificationInterpretationEvidence,
  Transaction,
  TransactionExtraction,
} from "~/core/transactions/contract";
import {
  NotFound,
  OperationResponse,
  PaywallRequired,
  ValidationFailed,
  acceptedStatus,
} from "~/shell/public-http/contract";
import {
  operationPolicy,
  userOwnedAgentScoped,
  verifiedWhatsAppHostedOnly,
  webSessionOnly,
} from "~/shell/canonical-policy/contract";

export const ResolveNeedsReviewItemInput = Schema.Struct({
  extraction: TransactionExtraction,
}).annotate({ identifier: "ResolveNeedsReviewItemInput" });

export type ResolveNeedsReviewItemInput = typeof ResolveNeedsReviewItemInput.Type;

const read = operationPolicy({
  access: userOwnedAgentScoped("read"),
  requiredTier: "free",
  agentConfirmation: "not-required",
  kind: "query",
});

const write = operationPolicy({
  access: userOwnedAgentScoped("write"),
  requiredTier: "free",
  agentConfirmation: "not-required",
  kind: "mutation",
});

const statementUpload = operationPolicy({
  access: verifiedWhatsAppHostedOnly,
  requiredTier: "free",
  agentConfirmation: "not-required",
  kind: "mutation",
});

const confirmedWrite = operationPolicy({
  access: userOwnedAgentScoped("write"),
  requiredTier: "free",
  agentConfirmation: "required",
  kind: "mutation",
});

const maximumReviewMaterialCharacters = 100_000;

export const ReviewMaterial = Schema.Union([
  Schema.Struct({
    available: Schema.Literal(true),
    text: Schema.String.check(Schema.isMaxLength(maximumReviewMaterialCharacters)),
    truncated: Schema.Boolean,
  }),
  Schema.Struct({
    available: Schema.Literal(false),
    reason: Schema.Literals(["expired", "unavailable"]),
  }),
]);

export const maximumReviewExcerptCharacters = 180;

export const ReviewPageContext = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      id: NeedsReviewItemId,
      reference: Schema.NonEmptyString,
      receivedAt: Schema.OptionFromOptionalKey(UtcTimestamp),
      expiresAt: UtcTimestamp,
      excerpt: Schema.OptionFromOptionalKey(
        Schema.String.check(Schema.isMaxLength(maximumReviewExcerptCharacters))
      ),
    })
  ).check(Schema.isMaxLength(reviewPageSize)),
});

export const IngestionGroup = HttpApiGroup.make("ingestion")
  .add(
    HttpApiEndpoint.get("getReviewPageContext", "/ingestion/review-workspace/context", {
      query: ReviewWorkspaceQuery,
      success: OperationResponse(ReviewPageContext),
      error: ValidationFailed,
    })
      .annotate(
        OpenApi.Description,
        "Browser-only, no-store source references and unconfirmed excerpts for one inbox page. At most 50 excerpts of 180 characters; expired or unavailable originals are omitted. Unavailable as an agent tool."
      )
      .annotateMerge(
        operationPolicy({
          access: webSessionOnly,
          requiredTier: "free",
          agentConfirmation: "not-required",
          kind: "query",
        })
      )
  )
  .add(
    HttpApiEndpoint.get("getReviewMaterial", "/ingestion/review-workspace/:id/material", {
      params: Schema.Struct({ id: NeedsReviewItemId }),
      success: OperationResponse(ReviewMaterial),
      error: NotFound,
    })
      .annotate(
        OpenApi.Description,
        "Browser-only, no-store original evidence delivery while the original purpose remains unexpired. Escaped text only; media locators never promise retained bytes. Unavailable as an agent tool."
      )
      .annotateMerge(
        operationPolicy({
          access: webSessionOnly,
          requiredTier: "free",
          agentConfirmation: "not-required",
          kind: "query",
        })
      )
  )
  .add(
    HttpApiEndpoint.get("getReviewItem", "/ingestion/review-workspace/:id", {
      params: Schema.Struct({ id: NeedsReviewItemId }),
      success: OperationResponse(ReviewDetail),
      error: NotFound,
    })
      .annotate(
        OpenApi.Description,
        "Read one owned ingestion item and its revision-bound draft. Expired drafts are not disclosed; the original deadline never extends."
      )
      .annotateMerge(read)
  )
  .add(
    HttpApiEndpoint.post("applyReviewEdit", "/ingestion/review-workspace/edits", {
      payload: ReviewCommand,
      success: OperationResponse(ReviewEditResult),
      error: ValidationFailed,
    })
      .annotate(
        OpenApi.Description,
        "Autosave a draft, skip pending items, or restore skipped items using their observed revisions. Every item must remain unexpired. Bulk decisions are atomic; an uncertain outcome requires a reread."
      )
      .annotateMerge(confirmedWrite)
  )
  .add(
    HttpApiEndpoint.get("getReviewWorkspace", "/ingestion/review-workspace", {
      query: ReviewWorkspaceQuery,
      success: OperationResponse(ReviewWorkspace),
      error: ValidationFailed,
    })
      .annotate(
        OpenApi.Description,
        "Read the ingestion inbox ordered by original evidence expiry, or retained created, skipped and expired history. Returns a complete pending count, bounded metadata page and the first item’s revision-bound detail. Original material is excluded. Use limit=0 for counts without item rows; the default limit is 50."
      )
      .annotateMerge(read)
  )
  .add(
    HttpApiEndpoint.post("enableEmailForwarding", "/ingestion/email-forwarding", {
      success: OperationResponse(EmailForwardingAddress),
    })
      .annotate(
        OpenApi.Description,
        "Idempotently enable one permanent unpredictable forwarding address for the caller. Later calls return the same address."
      )
      .annotateMerge(write)
  )
  .add(
    HttpApiEndpoint.get("getEmailForwarding", "/ingestion/email-forwarding", {
      success: OperationResponse(EmailForwardingStatus),
    })
      .annotate(
        OpenApi.Description,
        "Read the enabled address, remaining Free units in the current America/Bogota month, deferred email count, and exact reset instant. Trial and Pro report an uncapped remaining allowance."
      )
      .annotateMerge(read)
  )
  .add(
    HttpApiEndpoint.post("submitForExtraction", "/ingestion/statements", {
      payload: SubmitForExtractionInput,
      success: OperationResponse(StatementSubmission).pipe(HttpApiSchema.status(acceptedStatus)),
      error: [PaywallRequired, ValidationFailed],
    })
      .annotate(
        OpenApi.Description,
        "Publish one bounded CSV or XLSX directly attached in the verified WhatsApp conversation. The server stages bytes and binds upload provenance; browser and PAT callers cannot publish. Free includes one lifetime backfill consumed on capture; Trial and Pro permit ongoing submissions."
      )
      .annotateMerge(statementUpload)
  )
  .add(
    HttpApiEndpoint.get("getStatementSubmission", "/ingestion/statements/:id", {
      params: Schema.Struct({ id: StatementSubmissionId }),
      success: OperationResponse(StatementSubmission),
      error: NotFound,
    })
      .annotate(
        OpenApi.Description,
        "Read one owned statement submission and its complete accepted/review row accounting."
      )
      .annotateMerge(read)
  )
  .add(
    HttpApiEndpoint.get("listNeedsReviewItems", "/ingestion/needs-review", {
      query: Schema.Struct({
        status: Schema.OptionFromOptionalKey(NeedsReviewStatus),
        offset: Schema.OptionFromOptionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
        limit: Schema.OptionFromOptionalKey(
          Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))
        ),
      }),
      success: OperationResponse(Schema.Array(NeedsReviewItem)),
    })
      .annotate(
        OpenApi.Description,
        "List up to 100 of the caller's visible statement rows and forwarded emails requiring review, followed by retained resolution metadata. Use offset and limit to page, and status to filter. For one clarification question, request status=pending and limit=1. Pending statement items include parser-bounded original row evidence and email items reference their expiring IngestSample."
      )
      .annotateMerge(read)
  )
  .add(
    HttpApiEndpoint.post("resolveNeedsReviewItem", "/ingestion/needs-review/:id/resolve", {
      params: Schema.Struct({ id: NeedsReviewItemId }),
      payload: ResolveNeedsReviewItemInput,
      success: OperationResponse(Transaction),
      error: [NotFound, ValidationFailed],
    })
      .annotate(
        OpenApi.Description,
        "Resolve one pending statement row using its captured ServiceMarket, locale, and time zone. Atomically create the Transaction and immutable statement-line SourceAttestation, then erase original row evidence."
      )
      .annotateMerge(confirmedWrite)
  )
  .add(
    HttpApiEndpoint.post("skipNeedsReviewItem", "/ingestion/needs-review/:id/skip", {
      params: Schema.Struct({ id: NeedsReviewItemId }),
      success: OperationResponse(StatementSubmission),
      error: NotFound,
    })
      .annotate(
        OpenApi.Description,
        "Explicitly skip one pending statement row, erase its evidence, and complete clarification when no rows remain."
      )
      .annotateMerge(confirmedWrite)
  )
  .add(
    HttpApiEndpoint.post("abandonStatementSubmission", "/ingestion/statements/:id/abandon", {
      params: Schema.Struct({ id: StatementSubmissionId }),
      success: OperationResponse(StatementSubmission),
      error: NotFound,
    })
      .annotate(
        OpenApi.Description,
        "Permanently abandon pending statement clarification while preserving captured Transactions."
      )
      .annotateMerge(confirmedWrite)
  );

export const statementStagingPath = "/ingestion/statements/bytes";

export {
  maximumStatementBytes,
  StatementContentDigest,
  StatementFailureReason,
  StatementIdempotencyKey,
  StatementStagingId,
  StagedStatementBytes,
  StagedStatementReference,
  SubmitForExtractionInput,
  StatementSubmission,
  statementStagingLifetimeMilliseconds,
  statementSubmissionRetentionMilliseconds,
  maximumOutstandingStatementSubmissions,
  maximumStatementSubmissionsPerHour,
  statementParserRevision,
} from "~/core/ingestion/contract";

export { StatementSubmissionId, StatementSourceFormat } from "~/core/ingestion/contract";

export const StatementParseFailureReason = Schema.Literals([
  "unsupported-format",
  "resource-limit",
  "malformed-file",
]);

export class StatementParseFailed extends Data.TaggedError("StatementParseFailed")<{
  readonly safeReason: typeof StatementParseFailureReason.Type;
}> {}

export type ParsedStatement = Readonly<{
  sourceFormat: StatementSourceFormat;
  headers: readonly [string, ...ReadonlyArray<string>];
  rows: ReadonlyArray<ParsedStatementRow>;
}>;

const bytesPerKibibyte = 1024;

const maximumExpandedMebibytes = 12;

const maximumReferencedTextMebibytes = 8;

export const statementParserLimits = {
  maximumDecodedBytes: maximumStatementBytes,
  maximumExpandedBytes: maximumExpandedMebibytes * bytesPerKibibyte * bytesPerKibibyte,
  maximumRows: 20_000,
  maximumXlsxCells: 100_000,
  maximumReferencedTextBytes: maximumReferencedTextMebibytes * bytesPerKibibyte * bytesPerKibibyte,
} as const;

export const EmailInterpretationReviewReason = NotificationEmailInterpretationReviewReason;

export type EmailInterpretationReviewReason = NotificationEmailInterpretationReviewReason;

export const NotificationEmailInterpretationEvidence = Schema.Struct({
  ...NotificationInterpretationEvidence.fields,
  revision: InterpretationRevision,
});

export type NotificationEmailInterpretationEvidence =
  typeof NotificationEmailInterpretationEvidence.Type;

type InterpretedNotificationEmail = {
  readonly extraction: TransactionExtraction;
  readonly evidence: NotificationEmailInterpretationEvidence;
  readonly description: RedactedEmailText;
};

export type NotificationEmailModelInput = Readonly<{
  text: RedactedEmailText;
  receivedAt: DateTime.Utc;
}>;

type UnrecognizedNotificationEmail = { readonly modelInput: NotificationEmailModelInput };

export type NotificationEmailInterpretation = Data.TaggedEnum<{
  Interpreted: InterpretedNotificationEmail;
  NeedsReview: { readonly reason: EmailInterpretationReviewReason };
  Unrecognized: UnrecognizedNotificationEmail;
}>;

export const NotificationEmailInterpretation = Data.taggedEnum<NotificationEmailInterpretation>();

export type NotificationEmailOutcome = Data.TaggedEnum<{
  Interpreted: InterpretedNotificationEmail;
  NeedsReview: {
    readonly reason: EmailInterpretationReviewReason | "canonical-validation-failed";
  };
  Unrecognized: UnrecognizedNotificationEmail;
}>;

export const NotificationEmailOutcome = Data.taggedEnum<NotificationEmailOutcome>();

export const notificationEmailModelRevision = InterpretationRevision.make("hosted-model-email-v1");

export const NotificationEmailModelEvidence = Schema.Struct({
  extractor: Schema.Literal("hosted-model"),
  model: Schema.NonEmptyString,
  revision: InterpretationRevision,
});

export type NotificationEmailModelEvidence = typeof NotificationEmailModelEvidence.Type;

export const NotificationEmailModelOutput = Schema.Struct({
  confidence: Schema.Literals(["confident", "uncertain"]),
  amount: Schema.NullOr(Schema.String),
  currency: Schema.NullOr(Schema.String),
  direction: Schema.NullOr(Schema.Literals(["inflow", "outflow"])),
  occurredAt: Schema.NullOr(Schema.String),
  counterparty: Schema.NullOr(Schema.String),
});

export const NotificationEmailCategoryOutput = Schema.Struct({
  confidence: Schema.Literals(["confident", "uncertain"]),
  category: Schema.NullOr(Schema.String),
});

export type NotificationEmailModelOutcome = Data.TaggedEnum<{
  ModelExtracted: {
    readonly extraction: TransactionExtraction;
    readonly evidence: NotificationEmailModelEvidence;
  };
  NeedsReview: { readonly reason: Extract<EmailModelReviewReason, "model-uncertain"> };
}>;

export const NotificationEmailModelOutcome = Data.taggedEnum<NotificationEmailModelOutcome>();

export class EmailCatalogGenerationFailed extends Data.TaggedError("EmailCatalogGenerationFailed")<{
  readonly reason: "missing-formats" | "missing-fixture" | "stale-catalog";
}> {}
