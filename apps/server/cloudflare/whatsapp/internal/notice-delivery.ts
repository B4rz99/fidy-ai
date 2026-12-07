import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Cause, Clock, Data, DateTime, Effect, Exit, Match, Option, Result, Schema } from "effect";
import { Hex } from "effect/encoding";
import { IanaTimeZone } from "../../../src/core/_shared/context";
import type { DeliveryWindow } from "../../../src/core/_shared/time";
import { decideInsightDelivery, deliveryWindowOf } from "../../../src/core/insights/operations";
import type { TranscriptText } from "../../../src/core/agent/contract";
import {
  E164PhoneNumber,
  UserId,
  type WhatsAppAddress,
  WhatsAppBusinessPhoneNumberId,
  WhatsAppBusinessPortfolioId,
  WhatsAppBusinessScopedUserId,
} from "../../../src/core/identity/contract";
import {
  Notice,
  NoticeDecision,
  NoticeMessage,
  type NoticeOutcome,
  type TemplateNoticeKind,
} from "../../../src/core/notices/contract";
import { decideNotice, noticePolicy, retryNoticeAt } from "../../../src/core/notices/operations";
import {
  HostedDeliveryCorrelationToken,
  type InsightTemplateUnavailable,
  NoticeTemplateConfiguration,
  type WhatsAppSendFailed,
  type WhatsAppSentMessage,
} from "../../../src/shell/channels/whatsapp/contract";
import { HostedSender, TemplateSenders } from "../../../src/shell/channels/whatsapp/runtime";
import { isLinkReminderWanted } from "../../onboarding/operations";
import { liveOAuthConnection } from "../../oauth-agents/operations";
import { activePaidSubscriptionCondition } from "../../../src/shell/subscription/operations";
import {
  chargeLocalProvider,
  reserveSharedProviderSpend,
} from "../../resource-admission/operations";
import { preserveStoreAlarm, withStoreCapacity } from "../../runtime/sqlite/operations";
import { digestBytes } from "../../secret-material/operations";
import type { DeliverySend, NoticeEnvironment } from "../contract";
import { recordDeliveryReply, reserveDelivery, startDelivery } from "./native-delivery";

const spend = { phase: "noticeSend", units: 1 } as const;

const pageSize = 8;

const retentionPage = 128;

const NoticeRow = Schema.Struct({
  id: Schema.String,
  user_id: UserId,
  notice_json: Schema.String,
  correlation: HostedDeliveryCorrelationToken,
  not_before_ms: Schema.Int,
  expires_ms: Schema.Int,
  attempts: Schema.Int,
  started_ms: Schema.NullOr(Schema.Int),
  seen_ms: Schema.NullOr(Schema.Int),
});

type NoticeRow = typeof NoticeRow.Type;

const Recipient = Schema.Struct({
  time_zone: IanaTimeZone,
  portfolio: Schema.NullOr(WhatsAppBusinessPortfolioId),
  bsuid: Schema.NullOr(WhatsAppBusinessScopedUserId),
  endpoint: Schema.NullOr(WhatsAppBusinessPhoneNumberId),
  sandbox_phone: Schema.NullOr(E164PhoneNumber),
  last_inbound_ms: Schema.NullOr(Schema.Int),
  erasing: Schema.Literals([0, 1]),
});

type Recipient = typeof Recipient.Type;

type Contact = WhatsAppAddress & Readonly<{ sandboxPhone: Option.Option<E164PhoneNumber> }>;

type Body = Data.TaggedEnum<{
  Text: { readonly text: TranscriptText };
  Template: {
    readonly template: TemplateNoticeKind;
    readonly configuration: NoticeTemplateConfiguration;
  };
}>;

const Body = Data.taggedEnum<Body>();

type Staged = Readonly<{ row: NoticeRow; notice: Notice }>;

type Ready = Staged & Readonly<{ message: NoticeMessage; contact: Contact }>;

type Due = Staged & Readonly<{ contact: Contact; body: Body }>;

type SendOutcome = Extract<NoticeOutcome, "accepted" | "rejected" | "ambiguous">;

const latestInbound = (column: string): string =>
  `(SELECT i.${column} FROM hosted_whatsapp_inbound i WHERE i.user_id=u.id AND i.portfolio=u.whatsapp_portfolio_id AND i.bsuid=u.whatsapp_bsuid ORDER BY i.occurred_ms DESC LIMIT 1)`;

const findRecipient = Effect.fn(function* (user: UserId) {
  const sql = yield* SqliteClient;

  const [row] = yield* sql.unsafe(
    `SELECT u.time_zone,u.whatsapp_portfolio_id AS portfolio,u.whatsapp_bsuid AS bsuid,coalesce(${latestInbound("endpoint")},u.whatsapp_endpoint) AS endpoint,${latestInbound("sandbox_phone")} AS sandbox_phone,
    max(coalesce((SELECT max(i.occurred_ms) FROM hosted_whatsapp_inbound i WHERE i.user_id=u.id AND i.portfolio=u.whatsapp_portfolio_id AND i.bsuid=u.whatsapp_bsuid AND u.whatsapp_verified_at_ms<=i.occurred_ms+999),u.whatsapp_verified_at_ms),u.whatsapp_verified_at_ms) AS last_inbound_ms,
    EXISTS(SELECT 1 FROM erasure_requests) AS erasing FROM users u WHERE u.id=?`,
    [user]
  );

  if (row === undefined) return Option.none<Recipient>();

  return Option.some(yield* Schema.decodeUnknownEffect(Recipient)(row));
});

const contactOf = (recipient: Recipient): Option.Option<Contact> =>
  recipient.portfolio === null || recipient.bsuid === null || recipient.endpoint === null
    ? Option.none()
    : Option.some({
        portfolio: recipient.portfolio,
        bsuid: recipient.bsuid,
        endpoint: recipient.endpoint,
        sandboxPhone: Option.fromNullOr(recipient.sandbox_phone),
      });

const deliveryWindowAt = (
  facts: Readonly<{ now: number; expiresAt: number; timeZone: IanaTimeZone }>
): DeliveryWindow =>
  deliveryWindowOf(
    decideInsightDelivery({
      now: DateTime.makeUnsafe(facts.now),
      scheduledAt: DateTime.makeUnsafe(facts.now),
      expiresAt: DateTime.makeUnsafe(facts.expiresAt),
      timeZone: facts.timeZone,
    })
  );

const decide = (
  { row, notice }: Staged,
  facts: Readonly<{ recipient: Recipient; now: number }>
): NoticeDecision =>
  decideNotice({
    notice,
    now: facts.now,
    notBefore: row.not_before_ms,
    expiresAt: row.expires_ms,
    attempts: row.attempts,
    reachable: Option.isSome(contactOf(facts.recipient)),
    lastInboundAt: Option.fromNullOr(facts.recipient.last_inbound_ms),
    timeZone: facts.recipient.time_zone,
    window: deliveryWindowAt({
      now: facts.now,
      expiresAt: row.expires_ms,
      timeZone: facts.recipient.time_zone,
    }),
  });

const logRetry = (notice: Notice, reason: string, cause?: unknown): Effect.Effect<void> =>
  Effect.logWarning({
    component: "whatsapp-notice",
    kind: notice._tag,
    outcome: "retry",
    reason,
    cause,
  });

const settle = Effect.fn(function* ({ row, notice }: Staged, outcome: NoticeOutcome) {
  const sql = yield* SqliteClient;

  const settled =
    yield* sql`UPDATE whatsapp_notices SET outcome=${outcome},due_ms=NULL WHERE id=${row.id} AND outcome IS NULL RETURNING 1`;

  if (settled.length === 1) {
    yield* Effect.logInfo({ component: "whatsapp-notice", kind: notice._tag, outcome });
  }
});

const deferUntil = Effect.fn(function* (
  row: NoticeRow,
  until: number,
  storage: DurableObjectStorage
) {
  const sql = yield* SqliteClient;
  yield* sql`UPDATE whatsapp_notices SET due_ms=${until} WHERE id=${row.id} AND outcome IS NULL AND started_ms IS NULL`;
  yield* preserveStoreAlarm(storage, until);
});

const lease = Effect.fn(function* (staged: Staged, now: number, storage: DurableObjectStorage) {
  const sql = yield* SqliteClient;
  const retry = retryNoticeAt({ now, attempts: staged.row.attempts });
  yield* sql`UPDATE whatsapp_notices SET due_ms=${retry},attempts=attempts+1 WHERE id=${staged.row.id} AND outcome IS NULL AND started_ms IS NULL`;
  yield* preserveStoreAlarm(storage, retry);
});

const sendable = Effect.fn(function* (staged: Staged, storage: DurableObjectStorage) {
  const now = yield* Clock.currentTimeMillis;
  const sql = yield* SqliteClient;

  const [fresh] = yield* Schema.decodeUnknownEffect(
    Schema.Array(
      Schema.Struct({ seen_ms: Schema.NullOr(Schema.Int), started_ms: Schema.NullOr(Schema.Int) })
    )
  )(yield* sql`SELECT seen_ms,started_ms FROM whatsapp_notices WHERE id=${staged.row.id}`);

  if (fresh === undefined || (fresh.seen_ms !== null && fresh.started_ms === null)) {
    yield* settle(staged, "withdrawn");

    return Option.none<Ready>();
  }

  const found = yield* findRecipient(staged.row.user_id);

  if (Option.isNone(found) || found.value.erasing === 1) {
    yield* settle(staged, "withdrawn");

    return Option.none<Ready>();
  }

  const recipient = found.value;

  return yield* NoticeDecision.$match(decide(staged, { recipient, now }), {
    Drop: ({ outcome }) => Effect.as(settle(staged, outcome), Option.none<Ready>()),
    Defer: ({ until }) => Effect.as(deferUntil(staged.row, until, storage), Option.none<Ready>()),
    Send: ({ message }) =>
      Effect.succeed(
        Option.map(contactOf(recipient), (contact): Ready => ({ ...staged, message, contact }))
      ),
  });
});

const prepare = Effect.fn(function* (row: NoticeRow, storage: DurableObjectStorage) {
  const notice = yield* Schema.decodeEffect(Schema.fromJsonString(Notice))(row.notice_json);

  if (row.started_ms !== null) {
    yield* settle({ row, notice }, "ambiguous");

    return Option.none<Ready>();
  }

  const ready = yield* sendable({ row, notice }, storage);

  if (Option.isSome(ready)) yield* lease(ready.value, yield* Clock.currentTimeMillis, storage);

  return ready;
});

const contentDigest = Effect.fn(function* (body: Body) {
  const content = Body.$match(body, {
    Text: ({ text }) => "text:" + text,
    Template: ({ template, configuration }) => "template:" + configuration[template].name,
  });

  return Hex.encode(yield* digestBytes(new TextEncoder().encode(content)));
});

const deliveryOf = Effect.fn(function* (due: Due) {
  return {
    userId: due.row.user_id,
    family: "notice" as const,
    operationId: due.row.id,
    correlation: due.row.correlation,
    portfolio: due.contact.portfolio,
    bsuid: due.contact.bsuid,
    endpoint: due.contact.endpoint,
    sandboxPhone: Option.getOrNull(due.contact.sandboxPhone),
    deadline: due.row.expires_ms,
    contentDigest: yield* contentDigest(due.body),
  } satisfies typeof DeliverySend.Type;
});

const stillWanted = Effect.fn(function* (due: Due, now: number) {
  const sql = yield* SqliteClient;

  return yield* Match.value(noticePolicy(due.notice).wantedWhile).pipe(
    Match.tagsExhaustive({
      Independent: () => Effect.succeed(true),
      ProviderLink: ({ trialEndsAt }) => isLinkReminderWanted(due.row.user_id, trialEndsAt, now),
      OAuthConnection: ({ connectionId, expiresAt }) =>
        liveOAuthConnection({
          user: due.row.user_id,
          id: connectionId,
          expiresAt,
          now,
        }),
      TrialPeriod: ({ trialEndsAt }) =>
        Effect.gen(function* () {
          const paying = activePaidSubscriptionCondition({
            userId: due.row.user_id,
            nowEpochMs: now,
          });

          const wanted = yield* sql.unsafe(
            `SELECT 1 FROM users WHERE id=? AND trial_ends_at_ms=? AND trial_ends_at_ms>? AND NOT ${paying.sql}`,
            [due.row.user_id, trialEndsAt, now, ...paying.params]
          );

          return wanted.length === 1;
        }),
    })
  );
});

const start = Effect.fn(function* (
  due: Due,
  work: typeof DeliverySend.Type,
  storage: DurableObjectStorage
) {
  const sql = yield* SqliteClient;
  const now = yield* Clock.currentTimeMillis;

  if (Option.isNone(yield* sendable(due, storage))) return false;

  if (!(yield* stillWanted(due, now))) {
    yield* settle(due, "withdrawn");

    return false;
  }

  if (!(yield* chargeLocalProvider(spend, "user", now))) {
    yield* logRetry(due.notice, "user_spend_unavailable");

    return false;
  }

  if (!(yield* startDelivery(work, now))) {
    yield* settle(due, "withdrawn");

    return false;
  }

  const started =
    yield* sql`UPDATE whatsapp_notices SET started_ms=${now} WHERE id=${due.row.id} AND started_ms IS NULL AND outcome IS NULL RETURNING 1`;

  return started.length === 1;
});

const send = Effect.fn(function* (due: Due) {
  const hosted = yield* HostedSender;
  const templates = yield* TemplateSenders;

  return yield* Body.$match(due.body, {
    Text: ({ text }) =>
      hosted({
        recipient: due.contact.bsuid,
        sandboxPhone: due.contact.sandboxPhone,
        businessPhoneNumberId: due.contact.endpoint,
        text,
        confirmation: Option.none(),
        correlationToken: due.row.correlation,
      }),
    Template: ({ template, configuration }) =>
      templates.notice(configuration).send({
        template,
        recipient: due.contact.bsuid,
        businessPhoneNumberId: due.contact.endpoint,
        correlationToken: due.row.correlation,
      }),
  });
});

const certainty = (
  sent: Exit.Exit<WhatsAppSentMessage, WhatsAppSendFailed | InsightTemplateUnavailable>
): SendOutcome => {
  if (Exit.isSuccess(sent)) return "accepted";

  return Option.match(Cause.findErrorOption(sent.cause), {
    onNone: (): SendOutcome => "ambiguous",
    onSome: (failure) =>
      Match.value(failure).pipe(
        Match.tagsExhaustive({
          WhatsAppSendFailed: ({ deliveryCertainty }): SendOutcome => deliveryCertainty,
          InsightTemplateUnavailable: (): SendOutcome => "rejected",
        })
      ),
  });
};

const dispatch = Effect.fn(function* (
  due: Due,
  env: NoticeEnvironment,
  storage: DurableObjectStorage
) {
  const work = yield* deliveryOf(due);
  const reserved = yield* Effect.result(reserveDelivery(work, env));

  if (Result.isFailure(reserved)) {
    return yield* logRetry(due.notice, "route_unavailable", reserved.failure);
  }

  if (!reserved.success) return yield* logRetry(due.notice, "delivery_conflict");

  if (!(yield* reserveSharedProviderSpend(env.DIRECTORY, spend))) {
    return yield* logRetry(due.notice, "shared_spend_unavailable");
  }

  if (!(yield* withStoreCapacity("required")(start(due, work, storage)))) return;
  const sent = yield* Effect.exit(send(due));
  const outcome = certainty(sent);

  yield* withStoreCapacity("required")(
    Effect.gen(function* () {
      yield* recordDeliveryReply({
        userId: work.userId,
        operationId: work.operationId,
        family: work.family,
        endpoint: work.endpoint,
        correlation: work.correlation,
        state: outcome,
        message: Exit.isSuccess(sent) ? sent.value.messageEvidence.providerMessageId : null,
      });
      yield* settle(due, outcome);

      if (outcome === "accepted") {
        const sql = yield* SqliteClient;
        const sentAt = yield* Clock.currentTimeMillis;
        yield* sql`UPDATE whatsapp_notices SET seen_ms=${sentAt} WHERE id=${due.row.id} AND seen_ms IS NULL`;
      }
    })
  );
});

const bodyOf = Effect.fn(function* (ready: Ready, env: NoticeEnvironment) {
  return yield* NoticeMessage.$match(ready.message, {
    Text: ({ text }) => Effect.succeedSome(Body.Text({ text })),
    Template: ({ template }) =>
      Schema.decodeEffect(Schema.fromJsonString(NoticeTemplateConfiguration))(
        env.NOTICE_TEMPLATES_JSON
      ).pipe(
        Effect.map((configuration) => Option.some(Body.Template({ template, configuration }))),
        Effect.tapError((cause) => logRetry(ready.notice, "template_unavailable", cause)),
        Effect.orElseSucceed(() => Option.none<Body>())
      ),
  });
});

const deliverOne = Effect.fn(function* (
  row: NoticeRow,
  env: NoticeEnvironment,
  storage: DurableObjectStorage
) {
  const ready = yield* withStoreCapacity("required")(prepare(row, storage));

  if (Option.isNone(ready)) return;
  const body = yield* bodyOf(ready.value, env);

  if (Option.isNone(body)) return;
  yield* dispatch({ ...ready.value, body: body.value }, env, storage);
});

const DueRows = Schema.Array(NoticeRow);

export const deliverNotices = Effect.fn(function* (
  env: NoticeEnvironment,
  storage: DurableObjectStorage
) {
  const sql = yield* SqliteClient;
  const now = yield* Clock.currentTimeMillis;

  const rows = yield* Schema.decodeUnknownEffect(DueRows)(
    yield* sql`SELECT id,user_id,notice_json,correlation,not_before_ms,expires_ms,attempts,started_ms,seen_ms FROM whatsapp_notices WHERE outcome IS NULL AND due_ms<=${now} ORDER BY staged_ms,id LIMIT ${pageSize}`
  );

  const failures = yield* Effect.forEach(rows, (row) =>
    deliverOne(row, env, storage).pipe(
      Effect.as(0),
      Effect.catchCause((cause) =>
        Effect.logWarning({
          component: "whatsapp-notice",
          outcome: "retry",
          reason: "unavailable",
          cause,
        }).pipe(Effect.as(1))
      )
    )
  );

  yield* withStoreCapacity("required")(
    sql`DELETE FROM whatsapp_notices WHERE rowid IN(SELECT rowid FROM whatsapp_notices WHERE outcome IS NOT NULL AND retain_until_ms<=${now} ORDER BY retain_until_ms LIMIT ${retentionPage})`
  );
  yield* repairNoticeAlarm(now, storage);

  return { attempted: rows.length, failed: failures.reduce((sum, failed) => sum + failed, 0) };
});

const NextDue = Schema.Struct({ due: Schema.NullOr(Schema.Int) });

export const repairNoticeAlarm = Effect.fn(function* (
  current: number,
  storage: DurableObjectStorage
) {
  const sql = yield* SqliteClient;

  const [next] =
    yield* sql`SELECT min(at) AS due FROM (SELECT min(due_ms) AS at FROM whatsapp_notices WHERE outcome IS NULL UNION ALL SELECT min(retain_until_ms) FROM whatsapp_notices WHERE outcome IS NOT NULL)`;

  const { due } = yield* Schema.decodeUnknownEffect(NextDue)(next);

  return due === null ? false : yield* preserveStoreAlarm(storage, Math.max(current, due));
});
