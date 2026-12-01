import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Clock, Effect, Option, Schema } from "effect";
import {
  UserId,
  WhatsAppBusinessPhoneNumberId,
  WhatsAppBusinessPortfolioId,
  WhatsAppBusinessScopedUserId,
} from "../../../src/core/identity/contract";
import {
  HostedDeliveryCorrelationToken,
  type ProviderLinkTemplateSender,
} from "../../../src/shell/channels/whatsapp/contract";
import { protectConsentStatement } from "../../../src/shell/consent/operations";
import {
  activePaidSubscriptionCondition,
  activePaidSubscriptionForUserSelection,
} from "../../../src/shell/subscription/operations";
import type { ExternalEventBindings } from "../../directory/contract";
import {
  chargeLocalProvider,
  reserveSharedProviderSpend,
} from "../../resource-admission/operations";
import { preserveStoreAlarm, withStoreCapacity } from "../../runtime/sqlite/operations";
import { newId } from "../../secret-material/operations";
import type { DeliverySend } from "../../whatsapp/contract";
import { claimRegisteredSend, recordRegisteredSend } from "../../whatsapp/operations";
import { disclosureWindowAt } from "./category-window";
import { ConsentSubject } from "./consent-subject";
import { sendEvidence } from "./weekly-execution";

const requestLeadMs = 259_200_000;

const retryMs = 60_000;

const operationId = "provider-link-reminder";

const spend = { phase: "reminderSend", units: 4096 } as const;

const Pending = Schema.Struct({
  user_id: UserId,
  due_ms: Schema.Int,
  ends_ms: Schema.Int,
  portfolio: WhatsAppBusinessPortfolioId,
  bsuid: WhatsAppBusinessScopedUserId,
  endpoint: WhatsAppBusinessPhoneNumberId,
});

const Held = Schema.Struct({ correlation: HostedDeliveryCorrelationToken });

const findPending = Effect.fn(function* (now: number) {
  const sql = yield* SqliteClient;

  const paying = activePaidSubscriptionForUserSelection({
    users: { sql: "SELECT u.id", params: [] },
    nowEpochMs: now,
  });

  const guarded = protectConsentStatement({
    subject: ConsentSubject.Owner({ column: "u.id" }),
    requirement: "active",
    statement: {
      sql:
        "SELECT u.id AS user_id,u.trial_ends_at_ms-? AS due_ms,u.trial_ends_at_ms AS ends_ms,u.whatsapp_portfolio_id AS portfolio,u.whatsapp_bsuid AS bsuid,coalesce((SELECT i.endpoint FROM hosted_whatsapp_inbound i WHERE i.user_id=u.id AND i.portfolio=u.whatsapp_portfolio_id AND i.bsuid=u.whatsapp_bsuid ORDER BY i.occurred_ms DESC LIMIT 1),u.whatsapp_endpoint) AS endpoint FROM users u WHERE u.trial_ends_at_ms>? AND u.whatsapp_bsuid IS NOT NULL AND NOT EXISTS(SELECT 1 FROM provider_credentials c WHERE c.user_id=u.id) AND NOT EXISTS(SELECT 1 FROM provider_link_reminders r WHERE r.user_id=u.id AND r.claimed_ms IS NOT NULL) AND NOT " +
        paying.sql +
        " AND NOT EXISTS(SELECT 1 FROM erasure_requests) ",
      params: [requestLeadMs, now, ...paying.params],
    },
  });

  const [pending] = yield* Schema.decodeUnknownEffect(Schema.Array(Pending))(
    yield* sql.unsafe(guarded.sql + " LIMIT 1", guarded.params)
  );

  return Option.fromUndefinedOr(pending);
});

const holdAttempt = Effect.fn(function* (pending: typeof Pending.Type, now: number) {
  const sql = yield* SqliteClient;

  const [held] =
    yield* sql`INSERT INTO provider_link_reminders(user_id,correlation,attempt_ms) VALUES(${pending.user_id},${newId()},${now + retryMs}) ON CONFLICT(user_id) DO UPDATE SET attempt_ms=excluded.attempt_ms WHERE provider_link_reminders.attempt_ms<=${now} AND provider_link_reminders.claimed_ms IS NULL RETURNING correlation`;

  return held === undefined
    ? Option.none()
    : Option.some((yield* Schema.decodeUnknownEffect(Held)(held)).correlation);
});

const dispatch = Effect.fn(function* (
  pending: typeof Pending.Type,
  {
    env,
    sender,
    correlation,
  }: Readonly<{
    env: ExternalEventBindings;
    sender: ProviderLinkTemplateSender;
    correlation: HostedDeliveryCorrelationToken;
  }>
) {
  if (!(yield* reserveSharedProviderSpend(env.DIRECTORY, spend))) return;

  const binding = {
    userId: pending.user_id,
    family: "provider-link" as const,
    endpoint: pending.endpoint,
    operationId,
    correlation,
  };

  const one = yield* claimRegisteredSend(env, {
    ...binding,
    portfolio: pending.portfolio,
    bsuid: pending.bsuid,
    sandboxPhone: null,
    content: operationId,
    deadline: pending.ends_ms,
  });

  yield* one.claim;

  const sent = sender.send({
    recipient: pending.bsuid,
    businessPhoneNumberId: pending.endpoint,
    correlationToken: correlation,
  });

  const outcome = sendEvidence(yield* Effect.exit(sent));
  yield* recordRegisteredSend(env, {
    ...binding,
    state: outcome.certainty,
    message: Option.getOrNull(outcome.providerMessageId),
  });
});

export const remindProviderLink = Effect.fn(function* (
  env: ExternalEventBindings,
  sender: ProviderLinkTemplateSender,
  storage: DurableObjectStorage
) {
  const now = yield* Clock.currentTimeMillis;
  const found = yield* findPending(now);

  if (Option.isNone(found)) return;
  const pending = found.value;

  if (pending.due_ms > now) {
    yield* preserveStoreAlarm(storage, pending.due_ms);

    return;
  }

  const window = disclosureWindowAt(now);

  if (window !== now) {
    if (window < pending.ends_ms) yield* preserveStoreAlarm(storage, window);

    return;
  }

  yield* preserveStoreAlarm(storage, Math.min(pending.ends_ms, now + retryMs));
  const correlation = yield* holdAttempt(pending, now).pipe(withStoreCapacity("growth"));

  if (Option.isSome(correlation)) {
    yield* dispatch(pending, { env, sender, correlation: correlation.value });
  }
});

export const claimProviderLinkReminder = Effect.fn(function* (work: typeof DeliverySend.Type) {
  const sql = yield* SqliteClient,
    now = yield* Clock.currentTimeMillis;

  const [ready] =
    yield* sql`SELECT 1 FROM provider_link_reminders r JOIN users u ON u.id=r.user_id WHERE r.user_id=${work.userId} AND r.correlation=${work.correlation} AND r.claimed_ms IS NULL AND ${work.operationId}=${operationId} AND u.trial_ends_at_ms=${work.deadline} AND u.trial_ends_at_ms>${now} AND NOT EXISTS(SELECT 1 FROM provider_credentials c WHERE c.user_id=r.user_id) AND EXISTS(SELECT 1 FROM whatsapp_deliveries w WHERE w.user_id=r.user_id AND w.family='provider-link' AND w.operation_id=${operationId} AND w.correlation=r.correlation AND w.content_digest=${work.contentDigest} AND w.state='staged' AND w.route_ready=1 AND w.started_ms IS NULL)`;

  if (ready === undefined) return false;
  const paying = activePaidSubscriptionCondition({ userId: work.userId, nowEpochMs: now });

  const [paid] = yield* Schema.decodeUnknownEffect(
    Schema.Tuple([Schema.Struct({ paid: Schema.Literals([0, 1]) })])
  )(yield* sql.unsafe("SELECT " + paying.sql + " AS paid", paying.params));

  if (paid.paid === 1 || !(yield* chargeLocalProvider(spend, "user", now))) return false;

  const claimed =
    yield* sql`UPDATE provider_link_reminders SET claimed_ms=${now} WHERE user_id=${work.userId} AND correlation=${work.correlation} AND claimed_ms IS NULL AND NOT EXISTS(SELECT 1 FROM provider_credentials c WHERE c.user_id=provider_link_reminders.user_id) RETURNING 1`;

  return claimed.length === 1;
});

export const repairProviderLinkReminder = Effect.fn(function* (
  current: number,
  storage: DurableObjectStorage
) {
  const found = yield* findPending(current);

  return Option.isNone(found)
    ? false
    : yield* preserveStoreAlarm(storage, Math.max(current, found.value.due_ms));
});
