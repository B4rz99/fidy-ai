import { Clock, Effect } from "effect";
import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { protectConsentStatement } from "../../../src/shell/consent/operations";
import { ConsentSubject } from "../../../src/shell/consent/contract";
import type { ExternalEventBindings } from "../../directory/contract";
import { reserveExternalEventRoute } from "../../directory/operations";
import { withStoreCapacity } from "../../runtime/sqlite/operations";
import { type DeliverySend, type SendReply } from "../contract";

type Send = typeof DeliverySend.Type;

export const sendAllowed = ({
  work,
  now,
}: Readonly<{ work: Send; now: number }>): ReturnType<typeof protectConsentStatement> => {
  const statement = {
    sql: "SELECT id FROM users WHERE id=? AND whatsapp_portfolio_id=? AND whatsapp_bsuid=? AND NOT EXISTS(SELECT 1 FROM erasure_requests WHERE user_id=?)",
    params: [work.userId, work.portfolio, work.bsuid, work.userId],
  };

  const subject = ConsentSubject.User({ userId: work.userId });
  const live = protectConsentStatement({ subject, requirement: "active", statement });

  if (work.family !== "hosted" || work.deadline === null) return live;

  const retained = protectConsentStatement({
    subject,
    requirement: "granted",
    statement: {
      sql:
        statement.sql +
        ` AND EXISTS(SELECT 1 FROM hosted_turns t JOIN hosted_agent_sessions s ON s.id=t.session_id AND s.user_id=t.user_id JOIN hosted_whatsapp_inbound i ON i.turn_id=t.id AND i.user_id=t.user_id
      JOIN consent_history g ON g.id=json_extract(s.basis_json,'$.grantId') AND g.user_id=t.user_id AND g.record_type='processing_grant' AND json_extract(g.disclosure_json,'$.contentSha256')=json_extract(s.basis_json,'$.disclosureSha256')
      WHERE t.user_id=users.id AND t.id=? AND t.state='proposed' AND t.deadline_ms=? AND t.deadline_ms>? AND i.portfolio=users.whatsapp_portfolio_id AND i.bsuid=users.whatsapp_bsuid AND i.endpoint=? AND i.correlation=? AND i.answer_digest=?
      AND coalesce(i.sandbox_phone,'')=? AND users.whatsapp_verified_at_ms<=i.occurred_ms+999 AND i.occurred_ms+86400000>?)`,
      params: [
        ...statement.params,
        work.operationId,
        work.deadline,
        now,
        work.endpoint,
        work.correlation,
        work.contentDigest,
        work.sandboxPhone ?? "",
        now,
      ],
    },
  });

  return {
    sql: live.sql + " UNION ALL " + retained.sql,
    params: [...live.params, ...retained.params],
  };
};

const stage = Effect.fn(function* (work: Send) {
  const sql = yield* SqliteClient;
  const guard = sendAllowed({ work, now: yield* Clock.currentTimeMillis });
  const [live] = yield* sql.unsafe(guard.sql, guard.params);

  if (live === undefined) return false;
  yield* sql`INSERT INTO whatsapp_deliveries(user_id,family,operation_id,endpoint,correlation,portfolio,bsuid,sandbox_phone,original_deadline_ms,content_digest)
    VALUES(${work.userId},${work.family},${work.operationId},${work.endpoint},${work.correlation},${work.portfolio},${work.bsuid},${work.sandboxPhone},${work.deadline},${work.contentDigest})
    ON CONFLICT DO NOTHING`;

  const [exact] =
    yield* sql`SELECT 1 FROM whatsapp_deliveries WHERE user_id=${work.userId} AND family=${work.family} AND operation_id=${work.operationId} AND endpoint=${work.endpoint} AND correlation=${work.correlation}
    AND portfolio=${work.portfolio} AND bsuid=${work.bsuid} AND sandbox_phone IS ${work.sandboxPhone} AND original_deadline_ms IS ${work.deadline} AND content_digest=${work.contentDigest} AND started_ms IS NULL`;

  return exact !== undefined;
});

export const reserveDelivery = Effect.fn(function* (
  work: Send,
  env: Pick<ExternalEventBindings, "DIRECTORY">
) {
  if (!(yield* stage(work).pipe(withStoreCapacity("growth")))) return false;
  yield* reserveExternalEventRoute(env.DIRECTORY, {
    kind: "whatsapp",
    lookup: work.correlation,
    endpoint: work.endpoint,
    userId: work.userId,
    operationId: work.operationId,
    family: work.family,
  });
  const sql = yield* SqliteClient;

  const ready =
    yield* sql`UPDATE whatsapp_deliveries SET route_ready=1 WHERE user_id=${work.userId} AND family=${work.family} AND operation_id=${work.operationId} AND correlation=${work.correlation} AND content_digest=${work.contentDigest} AND state='staged' AND NOT EXISTS(SELECT 1 FROM erasure_requests) RETURNING 1`;

  return ready.length === 1;
});

export const startDelivery = Effect.fn(function* (work: Send, now: number) {
  const sql = yield* SqliteClient;
  const guard = sendAllowed({ work, now });

  const result = yield* sql.unsafe(
    `UPDATE whatsapp_deliveries SET started_ms=?,state='sending' WHERE user_id=? AND family=? AND operation_id=? AND correlation=? AND endpoint=? AND state='staged' AND route_ready=1 AND portfolio=? AND bsuid=? AND sandbox_phone IS ? AND content_digest=? AND original_deadline_ms IS ? AND started_ms IS NULL AND (original_deadline_ms IS NULL OR original_deadline_ms>?) AND EXISTS(${guard.sql})
        AND (family<>'hosted' OR NOT EXISTS(SELECT 1 FROM hosted_whatsapp_inbound i WHERE i.user_id=whatsapp_deliveries.user_id AND i.turn_id=whatsapp_deliveries.operation_id) OR EXISTS(SELECT 1 FROM hosted_turns t JOIN hosted_whatsapp_inbound i ON i.turn_id=t.id AND i.user_id=t.user_id WHERE t.id=whatsapp_deliveries.operation_id AND t.user_id=whatsapp_deliveries.user_id AND t.state='proposed' AND t.deadline_ms=whatsapp_deliveries.original_deadline_ms AND i.answer_digest=whatsapp_deliveries.content_digest AND i.correlation=whatsapp_deliveries.correlation AND i.endpoint=whatsapp_deliveries.endpoint AND i.portfolio=whatsapp_deliveries.portfolio AND i.bsuid=whatsapp_deliveries.bsuid AND i.sandbox_phone IS whatsapp_deliveries.sandbox_phone)) RETURNING 1`,
    [
      now,
      work.userId,
      work.family,
      work.operationId,
      work.correlation,
      work.endpoint,
      work.portfolio,
      work.bsuid,
      work.sandboxPhone,
      work.contentDigest,
      work.deadline,
      now,
      ...guard.params,
    ]
  );

  return result.length === 1;
});

export const recordDeliveryReply = Effect.fn(function* (work: typeof SendReply.Type) {
  const sql = yield* SqliteClient;
  yield* sql`UPDATE whatsapp_deliveries SET state=${work.state},provider_message_id=coalesce(provider_message_id,${work.message}) WHERE user_id=${work.userId} AND family=${work.family} AND operation_id=${work.operationId} AND correlation=${work.correlation}
    AND endpoint=${work.endpoint} AND started_ms IS NOT NULL AND state='sending' AND (provider_message_id IS NULL OR provider_message_id=${work.message}) AND NOT EXISTS(SELECT 1 FROM erasure_requests WHERE state<>'Draining')`;
});
