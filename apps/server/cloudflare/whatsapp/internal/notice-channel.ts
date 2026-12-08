import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Cause, Clock, Data, Effect, Exit, Match, Option, Result, Schema } from "effect";
import { Hex } from "effect/encoding";
import { IanaTimeZone } from "../../../src/core/_shared/context";
import type { TranscriptText } from "../../../src/core/agent/contract";
import {
  E164PhoneNumber,
  type UserId,
  WhatsAppBusinessPhoneNumberId,
  WhatsAppBusinessPortfolioId,
  WhatsAppBusinessScopedUserId,
} from "../../../src/core/identity/contract";
import { NoticeMessage, type TemplateNoticeKind } from "../../../src/core/notices/contract";
import {
  type InsightTemplateUnavailable,
  NoticeTemplateConfiguration,
  type WhatsAppSendFailed,
  type WhatsAppSentMessage,
} from "../../../src/shell/channels/whatsapp/contract";
import { HostedSender, TemplateSenders } from "../../../src/shell/channels/whatsapp/operations";
import type {
  NoticeChannelReach,
  NoticeSendOnceInput,
  NoticeSendOnceResult,
  NoticeSendOutcome,
} from "../../notices/contract";
import { reserveSharedProviderSpend } from "../../resource-admission/operations";
import { withStoreCapacity } from "../../runtime/sqlite/operations";
import { digestBytes } from "../../secret-material/operations";
import type { NoticeEnvironment } from "../contract";
import { type DeliverySend } from "../contract";
import { recordDeliveryReply, reserveDelivery, startDelivery } from "./delivery-lifecycle";

const spend = { phase: "noticeSend", units: 1 } as const;

const Recipient = Schema.Struct({
  time_zone: IanaTimeZone,
  portfolio: Schema.NullOr(WhatsAppBusinessPortfolioId),
  bsuid: Schema.NullOr(WhatsAppBusinessScopedUserId),
  endpoint: Schema.NullOr(WhatsAppBusinessPhoneNumberId),
  sandbox_phone: Schema.NullOr(E164PhoneNumber),
  last_inbound_ms: Schema.NullOr(Schema.Int),
  erasing: Schema.Literals([0, 1]),
});

const latestInbound = (column: string): string =>
  `(SELECT i.${column} FROM hosted_whatsapp_inbound i WHERE i.user_id=u.id AND i.portfolio=u.whatsapp_portfolio_id AND i.bsuid=u.whatsapp_bsuid ORDER BY i.occurred_ms DESC LIMIT 1)`;

export const whatsappNoticeReach = Effect.fn(function* (user: UserId) {
  const sql = yield* SqliteClient;

  const [row] = yield* sql.unsafe(
    `SELECT u.time_zone,u.whatsapp_portfolio_id AS portfolio,u.whatsapp_bsuid AS bsuid,coalesce(${latestInbound("endpoint")},u.whatsapp_endpoint) AS endpoint,${latestInbound("sandbox_phone")} AS sandbox_phone,
    max(coalesce((SELECT max(i.occurred_ms) FROM hosted_whatsapp_inbound i WHERE i.user_id=u.id AND i.portfolio=u.whatsapp_portfolio_id AND i.bsuid=u.whatsapp_bsuid AND u.whatsapp_verified_at_ms<=i.occurred_ms+999),u.whatsapp_verified_at_ms),u.whatsapp_verified_at_ms) AS last_inbound_ms,
    EXISTS(SELECT 1 FROM erasure_requests) AS erasing FROM users u WHERE u.id=?`,
    [user]
  );

  if (row === undefined) return Option.none<NoticeChannelReach>();

  const recipient = yield* Schema.decodeUnknownEffect(Recipient)(row);

  return Option.some({
    contact:
      recipient.portfolio === null || recipient.bsuid === null || recipient.endpoint === null
        ? Option.none()
        : Option.some({
            portfolio: recipient.portfolio,
            bsuid: recipient.bsuid,
            endpoint: recipient.endpoint,
            sandboxPhone: Option.fromNullOr(recipient.sandbox_phone),
          }),
    lastInboundAt: Option.fromNullOr(recipient.last_inbound_ms),
    timeZone: recipient.time_zone,
    erasing: recipient.erasing === 1,
  } satisfies NoticeChannelReach);
});

type Body = Data.TaggedEnum<{
  Text: { readonly text: TranscriptText };
  Template: {
    readonly template: TemplateNoticeKind;
    readonly configuration: NoticeTemplateConfiguration;
  };
}>;

const Body = Data.taggedEnum<Body>();

const bodyOf = Effect.fn(function* (message: NoticeMessage, env: NoticeEnvironment) {
  return yield* NoticeMessage.$match(message, {
    Text: ({ text }) => Effect.succeedSome(Body.Text({ text })),
    Template: ({ template }) =>
      Schema.decodeEffect(Schema.fromJsonString(NoticeTemplateConfiguration))(
        env.NOTICE_TEMPLATES_JSON
      ).pipe(
        Effect.map((configuration) => Option.some(Body.Template({ template, configuration }))),
        Effect.tapError((cause) =>
          Effect.logWarning({
            component: "notice-channel",
            outcome: "template_unavailable",
            cause,
          })
        ),
        Effect.orElseSucceed(() => Option.none<Body>())
      ),
  });
});

const contentDigest = Effect.fn(function* (body: Body) {
  const content = Body.$match(body, {
    Text: ({ text }) => "text:" + text,
    Template: ({ template, configuration }) => "template:" + configuration[template].name,
  });

  return Hex.encode(yield* digestBytes(new TextEncoder().encode(content)));
});

const send = Effect.fn(function* (input: NoticeSendOnceInput, body: Body) {
  const hosted = yield* HostedSender;
  const templates = yield* TemplateSenders;

  return yield* Body.$match(body, {
    Text: ({ text }) =>
      hosted({
        recipient: input.contact.bsuid,
        sandboxPhone: input.contact.sandboxPhone,
        businessPhoneNumberId: input.contact.endpoint,
        text,
        confirmation: Option.none(),
        correlationToken: input.correlation,
      }),
    Template: ({ template, configuration }) =>
      templates.notice(configuration).send({
        template,
        recipient: input.contact.bsuid,
        businessPhoneNumberId: input.contact.endpoint,
        correlationToken: input.correlation,
      }),
  });
});

const certainty = (
  sent: Exit.Exit<WhatsAppSentMessage, WhatsAppSendFailed | InsightTemplateUnavailable>
): NoticeSendOutcome => {
  if (Exit.isSuccess(sent)) return "accepted";

  return Option.match(Cause.findErrorOption(sent.cause), {
    onNone: (): NoticeSendOutcome => "ambiguous",
    onSome: (failure) =>
      Match.value(failure).pipe(
        Match.tagsExhaustive({
          WhatsAppSendFailed: ({ deliveryCertainty }): NoticeSendOutcome => deliveryCertainty,
          InsightTemplateUnavailable: (): NoticeSendOutcome => "rejected",
        })
      ),
  });
};

class SendStartRefused extends Data.TaggedError("SendStartRefused") {}

export const sendWhatsAppOnce = Effect.fn(function* (
  input: NoticeSendOnceInput,
  env: NoticeEnvironment
) {
  const sql = yield* SqliteClient;
  const body = yield* bodyOf(input.message, env);

  if (Option.isNone(body)) return "unavailable" satisfies NoticeSendOnceResult;

  const work = {
    userId: input.user,
    family: "notice" as const,
    operationId: input.operationId,
    correlation: input.correlation,
    portfolio: input.contact.portfolio,
    bsuid: input.contact.bsuid,
    endpoint: input.contact.endpoint,
    sandboxPhone: Option.getOrNull(input.contact.sandboxPhone),
    deadline: input.deadline,
    contentDigest: yield* contentDigest(body.value),
  } satisfies typeof DeliverySend.Type;

  const reserved = yield* Effect.result(reserveDelivery(work, env));

  if (Result.isFailure(reserved) || !reserved.success) {
    return "unavailable" satisfies NoticeSendOnceResult;
  }

  if (!(yield* reserveSharedProviderSpend(env.DIRECTORY, spend))) {
    return "unavailable" satisfies NoticeSendOnceResult;
  }

  const now = yield* Clock.currentTimeMillis;

  const started = yield* sql
    .withTransaction(
      Effect.gen(function* () {
        if (!(yield* input.beforeStart)) return "withheld" as const;

        if (!(yield* startDelivery(work, now))) return yield* new SendStartRefused();

        return "started" as const;
      })
    )
    .pipe(Effect.catchTag("SendStartRefused", () => Effect.succeed("refused" as const)));

  if (started !== "started") return started satisfies NoticeSendOnceResult;

  const sent = yield* Effect.exit(send(input, body.value));
  const outcome = certainty(sent);

  yield* withStoreCapacity("required")(
    recordDeliveryReply({
      userId: work.userId,
      operationId: work.operationId,
      family: work.family,
      endpoint: work.endpoint,
      correlation: work.correlation,
      state: outcome,
      message: Exit.isSuccess(sent) ? sent.value.messageEvidence.providerMessageId : null,
    })
  );

  return outcome;
});
