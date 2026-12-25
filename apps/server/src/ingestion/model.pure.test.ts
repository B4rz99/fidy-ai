import { assert, expect, it } from "@effect/vitest";
import { Result, Schema, Struct } from "effect";
import {
  type CsvRowEvidence,
  EmailForwardingLocalPart,
  EmailInterpretationReviewReason,
  EmailModelReviewReason,
  EmailNeedsReviewItem,
  EmailReviewReason,
  NeedsReviewItem,
  NeedsReviewStatus,
  ParsedStatementRow,
  ReviewCommand,
  ReviewStatus,
  ReviewSummary,
  ReviewWorkspaceQuery,
  SampleReviewCommand,
  StagedStatementReference,
  StatementAccounting,
  StatementFailureReason,
  StatementSubmission,
  StatementSubmissionStatus,
  SubmitForExtractionInput,
  type XlsxRowEvidence,
  maximumStatementBytes,
} from "./model.pure";

const Command = ReviewCommand.pipe(Schema.toTaggedUnion("_tag")).cases;

const timestamp = "2026-08-01T12:00:00Z";

const submissionId = "f1d1a000-0000-4000-8000-000000000401";

const reviewId = "f1d1a000-0000-4000-8000-000000000402";

const transactionId = "f1d1a000-0000-4000-8000-000000000403";

const idempotencyKey = "20000000-0000-4000-8000-000000000201";

const stagingId = "30000000-0000-4000-8000-000000000301";

it("keeps the canonical submission input to one bounded staged reference", () => {
  const decode = Schema.decodeUnknownResult(SubmitForExtractionInput);
  const reference = { byteLength: 42, sha256: "a".repeat(64), stagingId };
  const decoded = decode({ idempotencyKey, reference });
  assert(Result.isSuccess(decoded));
  expect(Object.keys(decoded.success).sort()).toEqual(["idempotencyKey", "reference"]);
  expect(decoded.success.reference).toEqual(reference);

  for (const invalid of [
    { idempotencyKey: "not-a-uuid", reference },
    { idempotencyKey, reference: { ...reference, byteLength: 0 } },
    { idempotencyKey, reference: { ...reference, byteLength: maximumStatementBytes + 1 } },
    { idempotencyKey, reference: { ...reference, sha256: "A".repeat(64) } },
    { idempotencyKey, reference: { ...reference, stagingId: "not-a-uuid" } },
    { idempotencyKey, reference: { ...reference, byteLength: 1.5 } },
  ]) {
    expect(Result.isFailure(decode(invalid))).toBe(true);
  }

  expect(Result.isSuccess(Schema.decodeResult(StagedStatementReference)(reference))).toBe(true);
});

it("accepts every public statement lifecycle and conserves its accounting", () => {
  const decodeSubmission = Schema.decodeUnknownResult(StatementSubmission);

  const common = {
    id: submissionId,
    sourceFormat: "csv",
    parserRevision: "parser-v1",
    submittedAt: timestamp,
  };

  const variants = [
    { ...common, status: "queued" },
    { ...common, status: "processing", startedAt: timestamp },
    {
      ...common,
      status: "completed",
      startedAt: timestamp,
      completedAt: "2026-08-01T12:01:00Z",
      accounting: { inputRows: 3, acceptedRows: 1, needsReviewRows: 2 },
    },
    {
      ...common,
      status: "failed",
      startedAt: timestamp,
      completedAt: "2026-08-01T12:01:00Z",
      failureReason: "malformed-file",
    },
  ];

  for (const variant of variants) {
    expect(Result.isSuccess(decodeSubmission(variant))).toBe(true);
  }

  expect(
    Result.isSuccess(
      Schema.decodeResult(StatementAccounting)({
        inputRows: 4,
        acceptedRows: 4,
        needsReviewRows: 0,
      })
    )
  ).toBe(true);

  const invalidAccounting = Schema.decodeResult(StatementAccounting)({
    inputRows: 3,
    acceptedRows: 1,
    needsReviewRows: 1,
  });

  expect(Result.isFailure(invalidAccounting)).toBe(true);
  expect(Result.isFailure(invalidAccounting) ? String(invalidAccounting.failure) : "").toContain(
    "inputRows"
  );

  for (const value of ["queued", "processing", "completed", "failed"]) {
    expect(Result.isSuccess(Schema.decodeUnknownResult(StatementSubmissionStatus)(value))).toBe(
      true
    );
  }

  for (const value of [
    "unsupported-format",
    "resource-limit",
    "malformed-file",
    "mapping-unavailable",
    "retention-expired",
  ]) {
    expect(Result.isSuccess(Schema.decodeUnknownResult(StatementFailureReason)(value))).toBe(true);
  }
});

it("requires ParsedStatementRow facts to match its CSV evidence", () => {
  const evidence: typeof CsvRowEvidence.Encoded = {
    sourceFormat: "csv",
    recordNumber: 1,
    startLine: 2,
    endLine: 2,
    rawRecord: "date;amount",
    fields: ["2026-08-01", "10"],
  };

  const decode = Schema.decodeUnknownResult(ParsedStatementRow);

  expect(
    Result.isSuccess(decode({ recordNumber: 1, fields: ["2026-08-01", "10"], evidence }))
  ).toBe(true);

  const mismatchedFields = decode({
    recordNumber: 1,
    fields: ["2026-08-01", "11"],
    evidence,
  });

  expect(Result.isFailure(mismatchedFields)).toBe(true);
  expect(Result.isFailure(mismatchedFields) ? String(mismatchedFields.failure) : "").toContain(
    "evidence"
  );
  expect(Result.isFailure(decode({ recordNumber: 1, fields: ["2026-08-01"], evidence }))).toBe(
    true
  );

  const xlsxEvidence: typeof XlsxRowEvidence.Encoded = {
    sourceFormat: "xlsx",
    sheetName: "Statement",
    sheetIndex: 0,
    rowNumber: 2,
    hidden: false,
    cells: [],
  };

  expect(
    Result.isSuccess(decode({ recordNumber: 1, fields: ["2026-08-01"], evidence: xlsxEvidence }))
  ).toBe(true);
});

it("keeps NeedsReviewItem lifecycle evidence and format consistent", () => {
  const csvEvidence: typeof CsvRowEvidence.Encoded = {
    sourceFormat: "csv",
    recordNumber: 1,
    startLine: 2,
    endLine: 2,
    rawRecord: "date;amount",
    fields: ["2026-08-01", "10"],
  };

  const xlsxEvidence: typeof XlsxRowEvidence.Encoded = {
    sourceFormat: "xlsx",
    sheetName: "Statement",
    sheetIndex: 0,
    rowNumber: 2,
    hidden: false,
    cells: [],
  };

  const common = {
    id: reviewId,
    submissionId,
    recordNumber: 1,
    reason: "missing-required-fact",
    serviceMarket: "CO",
    locale: "es-CO",
    timeZone: "America/Bogota",
    sourceFormat: "csv",
    sourceChannel: "statement-upload",
    parserRevision: "parser-v1",
    extractorRevision: "extractor-v1",
    issues: [{ path: "amount", message: "missing" }],
    createdAt: timestamp,
  };

  const decode = Schema.decodeUnknownResult(NeedsReviewItem);

  expect(
    Result.isSuccess(decode({ ...common, status: "pending", originalEvidence: csvEvidence }))
  ).toBe(true);

  const mismatchedEvidence = decode({
    ...common,
    status: "pending",
    originalEvidence: xlsxEvidence,
  });

  expect(Result.isFailure(mismatchedEvidence)).toBe(true);
  expect(Result.isFailure(mismatchedEvidence) ? String(mismatchedEvidence.failure) : "").toContain(
    "sourceFormat"
  );
  expect(Result.isSuccess(decode({ ...common, status: "expired" }))).toBe(true);
  expect(
    Result.isSuccess(
      decode({
        ...common,
        status: "resolved",
        transactionId,
        resolvedAt: "2026-08-02T12:00:00Z",
      })
    )
  ).toBe(true);

  for (const value of ["pending", "expired", "resolved"]) {
    expect(Result.isSuccess(Schema.decodeUnknownResult(NeedsReviewStatus)(value))).toBe(true);
  }
});

it("preserves partial review drafts and requires a Transaction identity only after creation", () => {
  const metadata = {
    id: reviewId,
    source: "statement",
    revision: 0,
    timeZone: "America/Bogota",
    reason: "missing-required-fact",
    createdAt: "2026-10-22T12:00:00.000Z",
    expiresAt: "2026-10-23T12:00:00.000Z",
  };

  for (const outcome of [
    { status: "pending" },
    { status: "created", transactionId },
    { status: "skipped" },
    { status: "expired" },
  ]) {
    const value = { ...metadata, ...outcome };
    expect(
      Schema.encodeSync(ReviewSummary)(Schema.decodeUnknownSync(ReviewSummary)(value))
    ).toEqual(value);
  }

  const draft = {
    amount: "100",
    currency: "COP",
    direction: "outflow",
    counterparty: "Mercado",
    occurredAt: "2026-10-22T12:00:00Z",
    categoryId: "10000000-0000-4000-8000-000000000001",
    userProvidedFields: ["money"],
  };

  const payload = { id: reviewId, revision: 0, draft };

  const command = Command.SaveDraft.make(
    Schema.decodeUnknownSync(Command.SaveDraft.mapFields(Struct.omit(["_tag"])))(payload)
  );

  const encodedCommand = Schema.encodeSync(ReviewCommand)(command);

  expect(encodedCommand).toMatchObject(payload);
  expect(Schema.decodeSync(ReviewCommand)(encodedCommand)).toEqual(command);
  expect(
    Result.isSuccess(Schema.decodeResult(ReviewWorkspaceQuery)({ status: "history", offset: 0 }))
  ).toBe(true);
  expect(
    Result.isFailure(Schema.decodeUnknownResult(ReviewSummary)({ ...metadata, status: "created" }))
  ).toBe(true);
  expect(
    Result.isFailure(
      Schema.decodeUnknownResult(ReviewSummary)({ ...metadata, status: "pending", transactionId })
    )
  ).toBe(true);
});

it("validates a bounded opaque forwarding local part without accepting surrounding text", () => {
  const decode = Schema.decodeUnknownResult(EmailForwardingLocalPart);

  for (const value of ["a".repeat(24), "z0_-".repeat(16)]) {
    expect(Result.isSuccess(decode(value))).toBe(true);
  }

  for (const value of [
    "a".repeat(23),
    "a".repeat(65),
    `!${"a".repeat(24)}`,
    `${"a".repeat(24)}!`,
    "A".repeat(24),
  ]) {
    expect(Result.isFailure(decode(value))).toBe(true);
  }
});

it("roundtrips pending email review with or without retained raw evidence and after expiry", () => {
  const base = {
    id: reviewId,
    receivedEmailId: submissionId,
    serviceMarket: "CO",
    locale: "es-CO",
    timeZone: "America/Bogota",
    sourceFormat: "notification-email",
    sourceChannel: "forwarded-email",
    sourceProvider: "cloudflare-email",
    messageEvidence: {
      channel: "email",
      provider: "cloudflare-email",
      providerMessageId: "message-1",
    },
    parserRevision: "parser-v1",
    extractorRevision: "extractor-v1",
    issues: [],
    createdAt: "2026-08-01T12:00:00.000Z",
  };

  for (const state of [
    { status: "pending", reason: "unknown-format", ingestSampleId: stagingId },
    { status: "pending", reason: "provider-retrieval-failed" },
    { status: "expired", reason: "consent-revoked" },
  ]) {
    const value = { ...base, ...state };
    expect(
      Schema.encodeSync(EmailNeedsReviewItem)(Schema.decodeUnknownSync(EmailNeedsReviewItem)(value))
    ).toEqual(value);
  }

  expect(
    Schema.decodeUnknownOption(EmailNeedsReviewItem)({
      ...base,
      status: "pending",
      reason: "unknown-format",
    })._tag
  ).toBe("None");
});

it("counts skipped and abandoned statement rows as accounted-for outcomes", () => {
  const value = {
    inputRows: 10,
    acceptedRows: 1,
    needsReviewRows: 2,
    skippedRows: 3,
    abandonedRows: 4,
  };

  expect(Result.isSuccess(Schema.decodeResult(StatementAccounting)(value))).toBe(true);
  expect(
    Result.isFailure(Schema.decodeResult(StatementAccounting)({ ...value, inputRows: 9 }))
  ).toBe(true);
});

it("accepts every closed email review reason and review status value", () => {
  for (const value of ["model-uncertain", "category-uncertain"]) {
    expect(Result.isSuccess(Schema.decodeUnknownResult(EmailModelReviewReason)(value))).toBe(true);
  }

  for (const value of ["unsupported-content", "ambiguous-format", "invalid-format"]) {
    expect(
      Result.isSuccess(Schema.decodeUnknownResult(EmailInterpretationReviewReason)(value))
    ).toBe(true);
  }

  expect(
    Result.isFailure(Schema.decodeUnknownResult(EmailInterpretationReviewReason)("unknown-format"))
  ).toBe(true);

  for (const value of [
    "unsupported-content",
    "ambiguous-format",
    "invalid-format",
    "model-uncertain",
    "category-uncertain",
    "canonical-validation-failed",
    "processing-interrupted",
  ]) {
    expect(Result.isSuccess(Schema.decodeUnknownResult(EmailReviewReason)(value))).toBe(true);
  }

  for (const value of ["pending", "created", "skipped", "expired"]) {
    expect(Result.isSuccess(Schema.decodeUnknownResult(ReviewStatus)(value))).toBe(true);
  }
});

const sampleId = "40000000-0000-4000-8000-000000000401";

const sampleDigest = "a".repeat(64);

it("requires a full lowercase SHA-256 digest on sample review versions", () => {
  const decode = Schema.decodeUnknownResult(SampleReviewCommand);

  expect(
    Result.isSuccess(
      decode({
        action: "approve",
        userId: sampleId,
        candidateId: sampleId,
        revision: 1,
        digest: sampleDigest,
      })
    )
  ).toBe(true);

  for (const digest of [
    "a".repeat(63),
    "a".repeat(65),
    "a",
    "g".repeat(64),
    "A".repeat(64),
    `x${sampleDigest}`,
    `${sampleDigest}x`,
  ]) {
    expect(
      Result.isFailure(
        decode({
          action: "approve",
          userId: sampleId,
          candidateId: sampleId,
          revision: 1,
          digest,
        })
      )
    ).toBe(true);
  }
});
