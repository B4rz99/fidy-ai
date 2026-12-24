import { Schema } from "effect";
import { UtcTimestamp } from "~/kernel/time.pure";
import {
  CapturedInterpretationContext,
  InterpretationRevision,
} from "~/interpretation-evidence/model.pure";
import { ProviderMessageEvidence } from "~/provider-evidence/model.pure";
import {
  EmailSourceFormat,
  ReceivedEmailId,
  StatementSourceFormat,
  StatementSubmissionId,
} from "~/ingestion/model.pure";
import { NotificationInterpretationEvidence, TransactionId } from "~/transactions/model.pure";

const maximumAttestationNameLength = 80;

export const SourceAttestationId = Schema.String.check(Schema.isUUID())
  .pipe(Schema.brand("SourceAttestationId"))
  .annotate({ identifier: "SourceAttestationId" });

export type SourceAttestationId = typeof SourceAttestationId.Type;

const SourceName = Schema.NonEmptyString.check(Schema.isTrimmed()).check(
  Schema.isMaxLength(maximumAttestationNameLength)
);

export const SourceAttestationCommon = Schema.Struct({
  id: SourceAttestationId,
  transactionId: TransactionId,
  ...CapturedInterpretationContext.fields,
  sourceChannel: Schema.OptionFromOptionalKey(SourceName),
  sourceProvider: Schema.OptionFromOptionalKey(SourceName),
  interpretationRevision: InterpretationRevision,
  createdAt: UtcTimestamp,
});

const ManualSourceAttestation = Schema.Struct({
  ...SourceAttestationCommon.fields,
  kind: Schema.Literal("manual"),
  reviewItemId: Schema.OptionFromOptionalKey(Schema.String.check(Schema.isUUID())),
  userProvidedFields: Schema.Literals([
    "money",
    "direction",
    "counterparty",
    "occurredAt",
    "categoryId",
  ]).pipe(Schema.Array, Schema.OptionFromOptionalKey),
});

export const StatementLineSourceAttestation = Schema.Struct({
  ...SourceAttestationCommon.fields,
  kind: Schema.Literal("statement-line"),
  statementSubmissionId: StatementSubmissionId,
  statementRecordNumber: Schema.Int.check(Schema.isGreaterThan(0)),
  statementContentHash: Schema.NonEmptyString,
  sourceFormat: StatementSourceFormat,
  extractorRevision: InterpretationRevision,
});

export type StatementLineSourceAttestation = typeof StatementLineSourceAttestation.Type;

export const NotificationEmailSourceAttestation = Schema.Struct({
  ...SourceAttestationCommon.fields,
  kind: Schema.Literal("notification-email"),
  receivedEmailId: ReceivedEmailId,
  messageEvidence: ProviderMessageEvidence,
  messageContentSha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u)),
  sourceFormat: EmailSourceFormat,
  extractorRevision: InterpretationRevision,
  deterministicInterpretation: Schema.OptionFromOptionalKey(NotificationInterpretationEvidence),
});

export type NotificationEmailSourceAttestation = typeof NotificationEmailSourceAttestation.Type;

const ConnectionMovementSource = Schema.Struct({
  ...SourceAttestationCommon.fields,
  kind: Schema.Literal("connection-movement"),
});

export const SourceAttestation = Schema.Union([
  ConnectionMovementSource,
  ManualSourceAttestation,
  StatementLineSourceAttestation,
  NotificationEmailSourceAttestation,
]).annotate({ identifier: "SourceAttestation" });

export type SourceAttestation = typeof SourceAttestation.Type;

export const SourceAttestationKind = Schema.Union([
  ConnectionMovementSource.fields.kind,
  ManualSourceAttestation.fields.kind,
  StatementLineSourceAttestation.fields.kind,
  NotificationEmailSourceAttestation.fields.kind,
]).annotate({ identifier: "SourceAttestationKind" });
