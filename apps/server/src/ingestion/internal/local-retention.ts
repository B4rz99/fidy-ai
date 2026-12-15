import { releaseDueMedia } from "./local-media";
import { settleBeforeDisposal } from "./original-writers";
import { recoverSamples } from "./sample-publication";
import { recoverDocumentStages, stageRetryMs } from "./local-document";
import {
  advanceEmailCapture,
  findEmailCaptureDue,
} from "~/ingestion/internal/email-capture/upkeep";
import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Array as Arr, Effect, Option, Schema } from "effect";
import {
  preserveStoreAlarm,
  withStoreCapacity,
} from "../../../cloudflare/runtime/sqlite/operations";
import { erasePrivateObject } from "~/private-objects/private-objects";
import type { LocalIngestionEnvironment } from "~/ingestion/ingestion-contract";

const pageSize = 32;

const voiceRetentionMs = 604_800_000;

const accountabilityLifetimeMs = 31_536_000_000;

const retryMs = 60_000;

const row = Schema.Struct({ id: Schema.String, user_id: Schema.String });

const countTrue = (outcomes: ReadonlyArray<boolean>): number => outcomes.filter(Boolean).length;

export const repairIngestionAlarm = Effect.fn(function* (
  current: number,
  storage: DurableObjectStorage
) {
  const sql = yield* SqliteClient;

  const [next] = yield* sql`SELECT min(column1) AS due FROM (VALUES
      ((SELECT min(coalesce(work_last_attempt_at_ms+${retryMs},work_published_at_ms)) FROM statement_submissions WHERE work_published_at_ms IS NOT NULL)),
      ((SELECT min(d.last_stage_attempt_at_ms+${stageRetryMs}) FROM statement_documents d WHERE d.last_stage_attempt_at_ms<d.expires_at_ms AND NOT EXISTS(SELECT 1 FROM statement_submissions s WHERE s.id=d.id))),
      ((SELECT min(due_ms) FROM media_capacity_receipts)),
      ((SELECT min(accepted_at_ms)+${accountabilityLifetimeMs} FROM media_submissions)),
      ((SELECT min(claimed_ms)+${voiceRetentionMs} FROM whatsapp_voice_refusals)),
      ((SELECT min(expires_at_ms) FROM media_submissions WHERE capacity_held=1 OR media_id IS NOT NULL OR caption IS NOT NULL)),
      ((SELECT min(retention_expires_at_ms) FROM statement_submissions s WHERE EXISTS(SELECT 1 FROM statement_parts WHERE submission_id=s.id))),
      ((SELECT min(forget_at_ms) FROM statement_document_origins)),
      ((SELECT min(due_ms) FROM ingest_sample_decisions)),
      ((SELECT min(expires_at_ms) FROM ingest_sample_candidates)),
      ((SELECT min(expires_at_ms) FROM statement_documents WHERE object_key IS NOT NULL)),
      ((SELECT min(received_at_ms) FROM statement_documents WHERE disposition=1)),
      ((SELECT min(evidence_expires_at_ms) FROM ingestion_review_items WHERE evidence_state='retained' OR draft_json IS NOT NULL OR suggestions_json IS NOT NULL)))`;

  const ingestion = Option.fromNullOr(
    yield* Schema.decodeUnknownEffect(Schema.NullOr(Schema.Int))(next?.due)
  );

  const email = yield* findEmailCaptureDue();

  const dues = Arr.getSomes([ingestion, email]);

  return dues.length === 0
    ? false
    : yield* preserveStoreAlarm(storage, Math.max(current, Math.min(...dues)));
});

const expireReviewContent = Effect.fn(function* (current: number) {
  const sql = yield* SqliteClient;

  return yield* withStoreCapacity("required")(
    Effect.gen(function* () {
      yield* sql`DELETE FROM ingest_sample_candidates WHERE id IN(SELECT id FROM ingest_sample_candidates WHERE expires_at_ms<=${current} ORDER BY expires_at_ms LIMIT ${pageSize})`;
      yield* sql`DELETE FROM whatsapp_voice_refusals WHERE rowid IN(SELECT rowid FROM whatsapp_voice_refusals WHERE claimed_ms<=${current - voiceRetentionMs} ORDER BY claimed_ms LIMIT ${pageSize})`;
      yield* sql`DELETE FROM ingestion_review_items WHERE source_kind='media' AND media_submission_id IN(SELECT id FROM media_submissions WHERE accepted_at_ms<=${current - accountabilityLifetimeMs} ORDER BY accepted_at_ms,id LIMIT ${pageSize})`;
      yield* sql`DELETE FROM media_submissions WHERE id IN(SELECT id FROM media_submissions WHERE accepted_at_ms<=${current - accountabilityLifetimeMs} ORDER BY accepted_at_ms,id LIMIT ${pageSize})`;
      yield* sql`UPDATE media_submissions SET caption=NULL,media_id=NULL,capacity_held=0 WHERE id IN(SELECT id FROM media_submissions WHERE expires_at_ms<=${current} AND (capacity_held=1 OR media_id IS NOT NULL OR caption IS NOT NULL) ORDER BY expires_at_ms LIMIT ${pageSize})`;
      yield* sql`UPDATE ingestion_review_items SET original_evidence=NULL,known_money_json=NULL,suggestions_json=NULL,draft_json=NULL,evidence_state=CASE WHEN evidence_state='retained' THEN 'expired' ELSE evidence_state END WHERE rowid IN(SELECT rowid FROM ingestion_review_items WHERE evidence_expires_at_ms<=${current} AND (evidence_state='retained' OR draft_json IS NOT NULL OR suggestions_json IS NOT NULL) ORDER BY evidence_expires_at_ms LIMIT ${pageSize})`;
    })
  );
});

const recoverStatements = Effect.fn(function* (
  current: number,
  storage: DurableObjectStorage,
  env: LocalIngestionEnvironment
) {
  const sql = yield* SqliteClient;

  const due = yield* withStoreCapacity("required")(
    Effect.gen(function* () {
      yield* sql`UPDATE statement_submissions SET status='failed',started_at_ms=coalesce(started_at_ms,${current}),completed_at_ms=${current},failure_reason='retention-expired',work_published_at_ms=NULL,work_last_attempt_at_ms=NULL WHERE id IN(SELECT id FROM statement_submissions WHERE retention_expires_at_ms<=${current} AND status IN ('queued','processing') ORDER BY retention_expires_at_ms LIMIT ${pageSize})`;
      yield* sql`DELETE FROM statement_document_origins WHERE rowid IN (SELECT rowid FROM statement_document_origins WHERE forget_at_ms<=${current} ORDER BY forget_at_ms LIMIT ${pageSize})`;
      yield* sql`DELETE FROM statement_parts WHERE rowid IN(SELECT p.rowid FROM statement_parts p JOIN statement_submissions s ON s.id=p.submission_id WHERE s.retention_expires_at_ms<=${current} ORDER BY s.retention_expires_at_ms,p.part LIMIT ${pageSize})`;
      yield* sql`DELETE FROM statement_backfill WHERE consumed_at_ms IS NULL AND submission_id IN(SELECT id FROM statement_documents WHERE expires_at_ms<=${current})`;

      return yield* sql`UPDATE statement_submissions SET work_last_attempt_at_ms=${current} WHERE id IN (SELECT id FROM statement_submissions WHERE work_published_at_ms IS NOT NULL AND (work_last_attempt_at_ms IS NULL OR work_last_attempt_at_ms<=${current - retryMs}) ORDER BY work_published_at_ms LIMIT ${pageSize}) RETURNING id,user_id`;
    })
  );

  const failures = yield* Effect.forEach(
    due,
    Effect.fnUntraced(function* (raw) {
      const item = yield* Schema.decodeUnknownEffect(row)(raw);

      const sent = yield* Effect.option(
        Effect.tryPromise(() =>
          env.STATEMENT_EXTRACTION_QUEUE.send({
            version: 1,
            userId: item.user_id,
            submissionId: item.id,
          })
        )
      );

      return Option.isNone(sent);
    })
  );

  const failed = countTrue(failures);

  yield* expireDocuments(current, env);
  const documents = yield* recoverDocumentStages(current, storage, env);

  return { attempted: due.length + documents.attempted, failed: failed + documents.failed };
});

export const recoverIngestion = Effect.fn(function* (
  current: number,
  storage: DurableObjectStorage,
  env: LocalIngestionEnvironment
) {
  const idle = { attempted: 0, failed: 0 };

  const tasks = [
    releaseDueMedia(env.DIRECTORY, current).pipe(Effect.as(idle)),
    expireReviewContent(current).pipe(Effect.as(idle)),
    recoverStatements(current, storage, env),
    advanceEmailCapture(current, env),
    recoverSamples(current, env),
    repairIngestionAlarm(current, storage).pipe(Effect.as(idle)),
  ] as const;

  const results = yield* Effect.all(tasks, { mode: "result", concurrency: 1 });

  const outcomes = yield* Effect.forEach(results, Effect.fromResult);

  return {
    attempted: outcomes.reduce((sum, outcome) => sum + outcome.attempted, 0),
    failed: outcomes.reduce((sum, outcome) => sum + outcome.failed, 0),
  };
});

const expireDocuments = Effect.fn(function* (current: number, env: LocalIngestionEnvironment) {
  const sql = yield* SqliteClient;

  const expired =
    yield* sql`SELECT id,user_id,object_key FROM statement_documents WHERE disposition=1 OR expires_at_ms<=${current} ORDER BY expires_at_ms LIMIT ${pageSize}`;

  yield* Effect.forEach(
    expired,
    Effect.fnUntraced(function* (raw) {
      const item = yield* Schema.decodeUnknownEffect(
        Schema.Struct({ ...row.fields, object_key: Schema.String })
      )(raw);

      yield* settleBeforeDisposal("statement", env.STATEMENT_STAGING_BUCKET, item);
      yield* erasePrivateObject({
        bucket: env.STATEMENT_STAGING_BUCKET,
        userId: item.user_id,
        key: item.object_key,
      });
      yield* withStoreCapacity("required")(
        Effect.gen(function* () {
          yield* sql`UPDATE statement_documents SET disposition=2,media_id='' WHERE user_id=${item.user_id} AND id=${item.id} AND disposition=1`;
          yield* sql`DELETE FROM statement_documents WHERE user_id=${item.user_id} AND id=${item.id} AND expires_at_ms<=${current}`;
          yield* sql`UPDATE statement_staging_objects SET object_deleted_at_ms=${current} WHERE id=${item.id} AND user_id=${item.user_id}`;
        })
      );
    }),
    { discard: true }
  );
});
