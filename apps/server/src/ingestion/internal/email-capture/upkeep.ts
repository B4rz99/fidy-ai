import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Clock, Effect, Option, Predicate, Schema } from "effect";
import { Hex } from "effect/encoding";
import { UserId } from "~/core/identity/contract";
import { ConsentSubject } from "~/shell/consent/contract";
import { protectConsentStatement } from "~/shell/consent/operations";
import { erasePrivateObject, userPrivateObjectPrefix } from "~/private-objects/private-objects";
import { withStoreCapacity } from "../../../../cloudflare/runtime/sqlite/operations";
import { captureWorkTrace } from "../../../../cloudflare/runtime/telemetry/operations";
import type { LocalIngestionEnvironment } from "~/ingestion/ingestion-contract";
import {
  settleSharedEmailCapacity,
  updateSharedCapacity,
} from "~/ingestion/internal/email-capacity";
import {
  settleBeforeDisposal,
  settleObservedOriginal,
} from "~/ingestion/internal/original-writers";
import { emailStageRetryMs, fail } from "./hops";
import { Receipt } from "./reading";
import { activateEmail, findAddressTimeZone, recordInterruptedEmail } from "./receipts";

const pageSize = 32;

const retryMs = 60_000;

const deferredRetryMs = 3_600_000;

const abandonmentMs = 900000;

const row = Schema.Struct({ id: Schema.String, user_id: Schema.String });

const countTrue = (outcomes: ReadonlyArray<boolean>): number => outcomes.filter(Boolean).length;

const activeForwardingRoute = Effect.fn(function* (user: UserId, id: unknown, localPart: unknown) {
  if (!Predicate.isString(id) || !Predicate.isString(localPart)) return false;

  return Option.isSome(yield* findAddressTimeZone(user, id, localPart));
});

const recoverEmailStages = Effect.fn(function* (current: number, env: LocalIngestionEnvironment) {
  const sql = yield* SqliteClient;

  const rows = yield* withStoreCapacity("required")(
    sql`UPDATE forwarded_email_receipts SET stage_checked_at_ms=${current} WHERE id IN(SELECT id FROM forwarded_email_receipts WHERE state='storing' AND stage_checked_at_ms<=${current - emailStageRetryMs} AND expires_at_ms>${current} ORDER BY stage_checked_at_ms LIMIT 8) RETURNING *`
  );

  yield* Effect.forEach(
    rows,
    Effect.fnUntraced(function* (raw) {
      const receipt = yield* Schema.decodeUnknownEffect(Receipt)(raw),
        user = yield* Schema.decodeUnknownEffect(UserId)(raw.user_id);

      if (!receipt.object_key.startsWith(userPrivateObjectPrefix(user) + "email/")) {
        return yield* fail();
      }

      const head = yield* Effect.tryPromise(() => env.EMAIL_BUCKET.head(receipt.object_key));
      yield* settleObservedOriginal("email", receipt.object_key, Option.fromNullOr(head));

      const stored =
        head?.size === receipt.byte_length &&
        head.customMetadata?.purpose === "forwarded-email" &&
        head.checksums.sha256 !== undefined &&
        Hex.encode(new Uint8Array(head.checksums.sha256)) === receipt.delivery_digest;

      yield* withStoreCapacity("required")(
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;

          const [active] =
            yield* sql`SELECT a.id,a.local_part FROM forwarded_email_receipts r LEFT JOIN forwarding_addresses a ON r.forwarding_address_id=a.id AND r.user_id=a.user_id WHERE r.user_id=${user} AND r.id=${receipt.id} AND r.state='storing' AND r.expires_at_ms>${now}`;

          if (active === undefined) return;

          if (!(yield* activeForwardingRoute(user, active.id, active.local_part))) {
            yield* sql`UPDATE forwarded_email_receipts SET state='discarding' WHERE user_id=${user} AND id=${receipt.id}`;

            return;
          }

          if (raw.capacity_claimed !== 1) {
            if (now >= receipt.received_at_ms + abandonmentMs) {
              yield* sql`UPDATE forwarded_email_receipts SET state='discarding' WHERE id=${receipt.id} AND state='storing' AND capacity_claimed=0`;
            }

            return;
          }

          if (stored) {
            yield* activateEmail(user, receipt.id, now);

            return;
          }

          if (now < receipt.received_at_ms + abandonmentMs) return;
          yield* recordInterruptedEmail(user, receipt.id, now);
          yield* sql`UPDATE forwarded_email_receipts SET state='queued' WHERE user_id=${user} AND id=${receipt.id}`;
        })
      );
    }),
    { discard: true }
  );

  return rows.length;
});

const expireEmails = Effect.fn(function* (current: number, env: LocalIngestionEnvironment) {
  const sql = yield* SqliteClient;

  const expired =
    yield* sql`SELECT id,user_id,object_key,state FROM forwarded_email_receipts WHERE state='discarding' OR (state IN ('storing','queued') AND expires_at_ms<=${current}) ORDER BY expires_at_ms LIMIT ${pageSize}`;

  yield* Effect.forEach(
    expired,
    Effect.fnUntraced(function* (raw) {
      const target = yield* Schema.decodeUnknownEffect(
        Schema.Struct({
          ...row.fields,
          user_id: UserId,
          object_key: Schema.String,
          state: Schema.String,
        })
      )(raw);

      yield* settleBeforeDisposal("email", env.EMAIL_BUCKET, target);
      yield* erasePrivateObject({
        userId: target.user_id,
        key: target.object_key,
        bucket: env.EMAIL_BUCKET,
      });
      yield* updateSharedCapacity(
        { directory: env.DIRECTORY, purpose: "email" },
        target.id,
        "Release"
      );
      yield* withStoreCapacity("required")(
        Effect.gen(function* () {
          if (target.state === "discarding") {
            yield* sql`DELETE FROM forwarded_email_receipts WHERE id=${target.id} AND user_id=${target.user_id} AND state='discarding'`;

            return;
          }

          yield* recordInterruptedEmail(target.user_id, target.id, current);
          yield* sql`DELETE FROM ingest_sample_candidates WHERE receipt_id=${target.id} AND user_id=${target.user_id} AND expires_at_ms<=${current}`;
          yield* sql`UPDATE forwarded_email_receipts SET state='expired',object_key=NULL,deferred_checked_at_ms=NULL WHERE id=${target.id} AND user_id=${target.user_id} AND expires_at_ms<=${current}`;
        })
      );
    }),
    { discard: true }
  );
});

const dispatchEmail = Effect.fn(function* (
  raw: unknown,
  current: number,
  env: LocalIngestionEnvironment
) {
  const sql = yield* SqliteClient;

  const target = yield* Schema.decodeUnknownEffect(
    Schema.Struct({
      ...row.fields,
      user_id: UserId,
      deferred_checked_at_ms: Schema.NullOr(Schema.Int),
    })
  )(raw);

  const claim = yield* withStoreCapacity("required")(
    Effect.gen(function* () {
      const authority = protectConsentStatement({
        subject: ConsentSubject.User({ userId: target.user_id }),
        requirement: "granted",
        statement: {
          sql: "SELECT 1 FROM users WHERE id=? AND NOT EXISTS(SELECT 1 FROM erasure_requests WHERE user_id=?)",
          params: [target.user_id, target.user_id],
        },
      });

      if ((yield* sql.unsafe(authority.sql, authority.params)).length !== 1) {
        yield* sql`UPDATE forwarded_email_receipts SET outcome='consent-revoked' WHERE id=${target.id} AND outcome IS NULL`;

        return false;
      }

      if (target.deferred_checked_at_ms !== null) {
        yield* activateEmail(target.user_id, target.id, current);
      }

      return (
        (yield* sql`UPDATE forwarded_email_receipts SET dispatch_sent_at_ms=${current} WHERE id=${target.id} AND outcome IS NULL AND deferred_checked_at_ms IS NULL AND expires_at_ms>${current} RETURNING id`)
          .length === 1
      );
    })
  );

  if (!claim) return Option.none<boolean>();
  const trace = yield* captureWorkTrace;

  const sent = yield* Effect.option(
    Effect.tryPromise(() =>
      env.FORWARDED_EMAIL_QUEUE.send({ receiptId: target.id, userId: target.user_id, ...trace })
    )
  );

  return Option.some(Option.isNone(sent));
});

const recoverEmails = Effect.fn(function* (current: number, env: LocalIngestionEnvironment) {
  const sql = yield* SqliteClient;
  yield* expireEmails(current, env);

  const completed =
    yield* sql`SELECT id FROM forwarded_email_receipts WHERE state='queued' AND outcome IS NOT NULL AND capacity_claimed=1 AND capacity_settled=0 ORDER BY received_at_ms LIMIT ${pageSize}`;

  yield* Effect.forEach(
    completed,
    (receipt) =>
      Schema.decodeUnknownEffect(Schema.String)(receipt.id).pipe(
        Effect.flatMap((id) => settleSharedEmailCapacity(env.DIRECTORY, id))
      ),
    { discard: true }
  );

  const candidates =
    yield* sql`SELECT id,user_id,deferred_checked_at_ms FROM forwarded_email_receipts WHERE state='queued' AND outcome IS NULL AND expires_at_ms>${current} AND (deferred_checked_at_ms IS NULL OR deferred_checked_at_ms<=${current - deferredRetryMs}) AND (dispatch_sent_at_ms IS NULL OR dispatch_sent_at_ms<=${current - retryMs}) ORDER BY coalesce(dispatch_sent_at_ms,received_at_ms),id LIMIT ${pageSize}`;

  const dispatches = yield* Effect.forEach(candidates, (raw) => dispatchEmail(raw, current, env));

  const attempts = dispatches.filter(Option.isSome).map((attempt) => attempt.value);

  return { attempted: attempts.length, failed: countTrue(attempts) };
});

export const advanceEmailCapture = Effect.fn(function* (
  current: number,
  env: LocalIngestionEnvironment
) {
  const staged = yield* recoverEmailStages(current, env);
  const processed = yield* recoverEmails(current, env);

  return { ...processed, attempted: staged + processed.attempted };
});

export const findEmailCaptureDue = Effect.fn(function* () {
  const sql = yield* SqliteClient;

  const [next] = yield* sql`SELECT min(column1) AS due FROM (VALUES
      ((SELECT min(stage_checked_at_ms) FROM forwarded_email_receipts WHERE state='discarding')),
      ((SELECT min(coalesce(dispatch_sent_at_ms,received_at_ms)) FROM forwarded_email_receipts WHERE state='queued' AND outcome IS NOT NULL AND capacity_claimed=1 AND capacity_settled=0)),
      ((SELECT min(stage_checked_at_ms+${emailStageRetryMs}) FROM forwarded_email_receipts WHERE state='storing')),
      ((SELECT min(expires_at_ms) FROM forwarded_email_receipts WHERE state IN ('storing','queued'))),
      ((SELECT min(coalesce(deferred_checked_at_ms,dispatch_sent_at_ms,received_at_ms)+CASE WHEN deferred_checked_at_ms IS NULL THEN ${retryMs} ELSE ${deferredRetryMs} END) FROM forwarded_email_receipts WHERE state='queued' AND outcome IS NULL)))`;

  return Option.fromNullOr(yield* Schema.decodeUnknownEffect(Schema.NullOr(Schema.Int))(next?.due));
});
