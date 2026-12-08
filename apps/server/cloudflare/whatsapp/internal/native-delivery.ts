import { reconcileLocalHostedReceipt } from "../../agent/operations";
import {
  claimLocalDisclosure,
  claimLocalReminderPurpose,
  isRetainedDisclosure,
  reconcileLocalReminder,
} from "../../insights/operations";
import { Clock, Effect, Option, Schema } from "effect";
import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { protectConsentStatement } from "../../../src/shell/consent/operations";
import { ConsentSubject } from "../../../src/shell/consent/contract";
import type { ExternalEventBindings } from "../../directory/contract";
import { lookupExternalEventRoute, reserveExternalEventRoute } from "../../directory/operations";
import { withStoreCapacity } from "../../runtime/sqlite/operations";
import {
  DeliveredObservation,
  DeliverySend,
  SendReply,
  type WhatsAppLifecycleWork,
  claimDeliveryUrl,
  replyDeliveryUrl,
  reserveDeliveryUrl,
  statusDeliveryUrl,
} from "../contract";
import {
  recordDeliveryReply,
  reserveDelivery,
  sendAllowed,
  startDelivery,
} from "./delivery-lifecycle";

const noContentStatus = 204;

const claimedStatus = 201;

const conflictStatus = 409;

type Send = typeof DeliverySend.Type;

const answer = (status: number): Response => new Response(null, { status });

const reserve = Effect.fn(function* (work: Send, env: Pick<ExternalEventBindings, "DIRECTORY">) {
  return answer((yield* reserveDelivery(work, env)) ? noContentStatus : conflictStatus);
});

const claimFamily = Effect.fn(function* (
  work: Send,
  enabled: { category: boolean; weekly: boolean }
) {
  if (work.family === "disclosure") return yield* claimLocalDisclosure(work, enabled);

  if (work.family !== "proactivity") return true;
  const sql = yield* SqliteClient;

  const [ready] =
    yield* sql`SELECT 1 FROM whatsapp_deliveries WHERE user_id=${work.userId} AND family='proactivity' AND operation_id=${work.operationId} AND correlation=${work.correlation} AND route_ready=1 AND started_ms IS NULL AND state='staged'`;

  return ready !== undefined && (yield* claimLocalReminderPurpose(work, enabled));
});

const start = Effect.fn(function* (work: Send, enabled: { category: boolean; weekly: boolean }) {
  return yield* withStoreCapacity("required")(
    Effect.gen(function* () {
      const sql = yield* SqliteClient;
      const now = yield* Clock.currentTimeMillis;
      const guard = sendAllowed({ work, now });
      const [live] = yield* sql.unsafe(guard.sql, guard.params);

      if (live === undefined) return answer(conflictStatus);

      if (!(yield* claimFamily(work, enabled))) return answer(conflictStatus);

      return answer((yield* startDelivery(work, now)) ? claimedStatus : conflictStatus);
    })
  );
});

type WeeklyLimits = Partial<
  Readonly<{ PROACTIVITY_ASK_AFTER: string; PROACTIVITY_PAUSE_AFTER: string }>
>;

const settledStatus = Effect.fn(function* (
  work: typeof DeliveredObservation.Type,
  limits: WeeklyLimits
) {
  if (
    work.family === "disclosure" &&
    (yield* isRetainedDisclosure(work.userId, work.operationId))
  ) {
    return answer(noContentStatus);
  }

  if (work.family === "proactivity") {
    yield* reconcileLocalReminder(work.userId, work.operationId, limits);

    return answer(noContentStatus);
  }

  if (
    work.family === "hosted" &&
    (yield* reconcileLocalHostedReceipt(work.userId, work.operationId))
  ) {
    return answer(noContentStatus);
  }

  return answer(noContentStatus);
});

const status = Effect.fn(function* (work: typeof DeliveredObservation.Type, limits: WeeklyLimits) {
  const sql = yield* SqliteClient;
  const event = work.evidence;

  const bsuid = event.recipientUserId ?? null,
    phone = event.recipientPhone ?? null;

  const [row] =
    yield* sql`SELECT EXISTS(SELECT 1 FROM erasure_requests WHERE user_id=d.user_id) AS draining FROM whatsapp_deliveries d JOIN users u ON u.id=d.user_id AND u.whatsapp_portfolio_id=d.portfolio AND u.whatsapp_bsuid=d.bsuid
    WHERE d.user_id=${work.userId} AND d.operation_id=${work.operationId} AND d.family=${work.family} AND d.portfolio=${event.portfolio}
      AND d.endpoint=${event.businessPhoneNumberId} AND d.correlation=${event.correlationToken} AND d.started_ms IS NOT NULL
      AND (d.provider_message_id IS NULL OR d.provider_message_id=${event.providerMessageId})
      AND ((d.sandbox_phone IS NULL AND d.bsuid=${bsuid}) OR (d.sandbox_phone=${phone} AND (${bsuid} IS NULL OR d.bsuid=${bsuid})))
      AND ${event.occurredAtMs}+1000>=d.started_ms AND ${event.occurredAtMs}<=${event.receivedAtMs}+300000
      AND NOT EXISTS(SELECT 1 FROM erasure_requests WHERE user_id=d.user_id AND state<>'Draining')`;

  if (row === undefined) return answer(noContentStatus);

  const [fresh] =
    yield* sql`INSERT INTO whatsapp_delivery_status(user_id,family,operation_id,provider_message_id,outcome,occurred_ms)
    VALUES(${work.userId},${work.family},${work.operationId},${event.providerMessageId},${event.outcome},${event.occurredAtMs}) ON CONFLICT DO NOTHING RETURNING 1`;

  const settled =
    row.draining === 1 ? Effect.succeed(answer(noContentStatus)) : settledStatus(work, limits);

  if (fresh === undefined) return yield* settled;
  yield* sql`UPDATE whatsapp_deliveries SET provider_message_id=coalesce(provider_message_id,${event.providerMessageId}),
    state=CASE WHEN state='delivered' OR (family='hosted' AND state='rejected') THEN state WHEN ${event.outcome}='delivered' AND (family<>'hosted' OR ${event.receivedAtMs}<=original_deadline_ms) THEN 'delivered'
    WHEN state='rejected' THEN state WHEN ${event.outcome}='failed' THEN 'rejected' WHEN family<>'hosted' AND state IN ('sending','ambiguous') THEN 'accepted' ELSE state END,
    delivered_at_ms=CASE WHEN ${event.outcome}='delivered' AND (family<>'hosted' OR state<>'rejected') AND (family<>'hosted' OR ${event.receivedAtMs}<=original_deadline_ms) THEN coalesce(delivered_at_ms,${event.occurredAtMs}) ELSE delivered_at_ms END
    WHERE user_id=${work.userId} AND family=${work.family} AND operation_id=${work.operationId}`;

  return yield* settled;
});

export const nativeDeliveryRequest = Effect.fn(function* (
  request: Request,
  env: Pick<ExternalEventBindings, "DIRECTORY"> &
    Partial<Readonly<{ PROACTIVITY_ENABLED: string; WEEKLY_SUMMARY_ENABLED: string }>> &
    WeeklyLimits,
  owns: (id: string) => boolean
) {
  const body: unknown = yield* Effect.tryPromise(() => request.json());

  if (request.url === claimDeliveryUrl || request.url === reserveDeliveryUrl) {
    const work = yield* Schema.decodeUnknownEffect(DeliverySend)(body);

    if (!owns(work.userId)) return answer(conflictStatus);

    return request.url === reserveDeliveryUrl
      ? yield* reserve(work, env)
      : yield* start(work, {
          category: env.PROACTIVITY_ENABLED === "enabled",
          weekly: env.WEEKLY_SUMMARY_ENABLED === "enabled",
        });
  }

  if (request.url === replyDeliveryUrl) {
    const work = yield* Schema.decodeUnknownEffect(SendReply)(body);

    if (!owns(work.userId)) return answer(noContentStatus);
    yield* recordDeliveryReply(work);

    return answer(noContentStatus);
  }

  const work = yield* Schema.decodeUnknownEffect(DeliveredObservation)(body);

  return owns(work.userId)
    ? yield* status(work, env).pipe(withStoreCapacity("required"))
    : answer(noContentStatus);
});

export const routeWhatsAppStatus = Effect.fn(function* (
  event: typeof WhatsAppLifecycleWork.Type,
  env: ExternalEventBindings
) {
  const route = yield* lookupExternalEventRoute(env.DIRECTORY, {
    kind: "whatsapp",
    lookup: event.correlationToken,
    endpoint: event.businessPhoneNumberId,
  });

  if (Option.isNone(route)) return;
  const { userId, operationId, family } = route.value;

  const body = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
    userId,
    operationId,
    family,
    evidence: event,
  });

  const response = yield* Effect.tryPromise((signal) =>
    env.USER_STORE.getByName(userId).fetch(statusDeliveryUrl, { method: "POST", body, signal })
  );

  if (!response.ok) return yield* Effect.fail("delivery-status-unavailable" as const);
});
