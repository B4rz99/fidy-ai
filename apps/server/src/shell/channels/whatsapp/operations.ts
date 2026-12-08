import { type ReadonlyMoney, encodeMoneyAmount } from "~/core/_shared/money";
import { listLaunchCategories } from "~/core/categories/operations";
import {
  type HostedDeliveryCorrelationToken,
  type InsightTemplateSender,
  type NoticeTemplateConfiguration,
  type NoticeTemplateSender,
  type ProactivityTemplateSender,
  type WeeklyQuestionSender,
  WhatsAppBatchTooLarge,
  type WhatsAppBusinessPhoneNumberId,
  type WhatsAppDelivery,
  WhatsAppDeliveryKey,
  type WhatsAppIdentityChangeEvent,
  type WhatsAppLifecycleAuthentication,
  type WhatsAppWebhookReceipt,
  maxWhatsAppDeliveryEvents,
} from "./contract";
import {
  Context,
  DateTime,
  Effect,
  Array as EffectArray,
  Layer,
  Option,
  type Redacted,
  Schema,
} from "effect";
import type { HttpClient } from "effect/http";
import {
  type E164PhoneNumber,
  WhatsAppBusinessPortfolioId,
  type WhatsAppBusinessScopedUserId,
} from "~/core/identity/contract";
import { type TranscriptText } from "~/core/agent/contract";
import {
  RawKapsoEnvelope,
  RawMetaEnvelope,
  authenticateAndDecodeKapsoBody,
  decodeLifecycleStatus,
  invalidKapsoPayload,
  projectEvent,
  projectHostedStatus,
  projectIdentityChange,
} from "~/shell/channels/whatsapp/internal/kapso-webhook";
import { makeWhatsAppDelivery } from "~/shell/channels/whatsapp/internal/kapso-client";
import { buildInsightTemplateSender } from "~/shell/channels/whatsapp/internal/insight-template";
import { buildNoticeTemplateSender } from "~/shell/channels/whatsapp/internal/notice-template";
import { buildProactivityTemplateSender } from "~/shell/channels/whatsapp/internal/proactivity-template";
import { buildWeeklyQuestionSender } from "~/shell/channels/whatsapp/internal/weekly-question";
import {
  OutboundHttp,
  type OutboundHttpService,
  makeKapsoOutboundHttp,
} from "~/shell/outbound-http/operations";

export const authenticateWhatsAppInbound = Effect.fn(function* (input: {
  readonly rawBody: Uint8Array;
  readonly secret: Redacted.Redacted<string>;
  readonly signature: string;
  readonly deliveryKey: string;
  readonly businessPortfolioId: string;
  readonly receivedAt: DateTime.Utc;
}) {
  const unknown = yield* authenticateAndDecodeKapsoBody(input);

  const deliveryKey = yield* Schema.decodeEffect(WhatsAppDeliveryKey)(input.deliveryKey).pipe(
    Effect.mapError(invalidKapsoPayload)
  );

  const businessPortfolioId = yield* Schema.decodeEffect(WhatsAppBusinessPortfolioId)(
    input.businessPortfolioId
  ).pipe(Effect.mapError(invalidKapsoPayload));

  const envelope = yield* Schema.decodeUnknownEffect(RawKapsoEnvelope)(unknown).pipe(
    Effect.mapError(invalidKapsoPayload)
  );

  const rawEvents = "data" in envelope ? envelope.data : [envelope];

  if (rawEvents.length > maxWhatsAppDeliveryEvents) {
    return yield* new WhatsAppBatchTooLarge();
  }

  const events = yield* Effect.forEach(
    rawEvents,
    (event) => projectEvent(event, businessPortfolioId, input.receivedAt),
    {
      concurrency: 1,
    }
  ).pipe(Effect.mapError(invalidKapsoPayload));

  const [first, ...rest] = events;

  return { deliveryKey, events: [first, ...rest] } satisfies WhatsAppWebhookReceipt;
});

export const authenticateHostedStatus = Effect.fn(function* (
  input: WhatsAppLifecycleAuthentication
) {
  const latest = yield* decodeLifecycleStatus(input);

  if (Option.isNone(latest)) return yield* invalidKapsoPayload("uncorrelated hosted status");

  return projectHostedStatus(latest.value);
});

export const authenticateDisclosureStatus = Effect.fn(function* (
  input: WhatsAppLifecycleAuthentication
) {
  const latest = yield* decodeLifecycleStatus(input);

  if (Option.isNone(latest)) return yield* invalidKapsoPayload("uncorrelated disclosure status");

  return { ...latest.value.evidence, businessPhoneNumberId: latest.value.businessPhoneNumberId };
});

export const authenticateIdentityChange = Effect.fn(function* (input: {
  readonly rawBody: Uint8Array;
  readonly secret: Redacted.Redacted<string>;
  readonly signature: string;
  readonly businessPortfolioId: string;
  readonly receivedAt: DateTime.Utc;
}) {
  const unknown = yield* authenticateAndDecodeKapsoBody(input);

  const businessPortfolioId = yield* Schema.decodeEffect(WhatsAppBusinessPortfolioId)(
    input.businessPortfolioId
  ).pipe(Effect.mapError(invalidKapsoPayload));

  const envelope = yield* Schema.decodeUnknownEffect(RawMetaEnvelope)(unknown).pipe(
    Effect.mapError(invalidKapsoPayload)
  );

  const messages = envelope.entry.flatMap((entry) =>
    entry.changes.flatMap((change) => change.value.messages ?? [])
  );

  if (messages.length > maxWhatsAppDeliveryEvents) return yield* new WhatsAppBatchTooLarge();

  const projected = yield* Effect.forEach(
    messages,
    (message) => projectIdentityChange(message, businessPortfolioId, input.receivedAt),
    { concurrency: 1 }
  );

  const changes: ReadonlyArray<WhatsAppIdentityChangeEvent> = EffectArray.getSomes(projected);

  return changes;
});

export const formatWhatsAppMoney = (money: ReadonlyMoney): string => {
  const [whole = "", fraction] = encodeMoneyAmount(money.amount).split(".");
  const amount = `${whole.replace(/\B(?=(\d{3})+(?!\d))/gu, ".")}${fraction === undefined ? "" : `,${fraction}`}`;

  return `${amount} ${money.currency === "COP" ? "pesos" : money.currency}`;
};

const months = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre",
];

export const formatWhatsAppDate = (date: string): string => {
  const [year, month, day] = date.split("-");

  return `${Number(day)} de ${months[Number(month) - 1]} de ${year}`;
};

export const formatWhatsAppLocalDate = ({
  date,
  timeZone,
}: Readonly<{ date: DateTime.Utc; timeZone: string }>): Option.Option<string> =>
  Option.map(DateTime.setZoneNamed(date, timeZone), (local) =>
    formatWhatsAppDate(DateTime.formatIsoDate(local))
  );

const echoedCounterpartyLength = 40;

const linkLike = /:\/\/|^www\.|@|[\p{L}\p{N}-]\.\p{L}{2,}/iu;

export const formatWhatsAppCounterparty = (name: string): Option.Option<string> => {
  const words = name
    .split(/\s+/u)
    .filter((word) => !linkLike.test(word))
    .join(" ")
    .replaceAll(/[*_~`\p{Cc}]/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();

  const echoed = words.slice(0, echoedCounterpartyLength).trim();

  return /[\p{L}\p{N}]/u.test(echoed) ? Option.some(echoed) : Option.none();
};

export const formatWhatsAppCategory = (id: string): Option.Option<string> =>
  Option.map(
    Option.fromUndefinedOr(listLaunchCategories().find((category) => category.id === id)),
    ({ label }) => label
  );

export const makeHostedSender = ({
  apiKey,
  httpClient,
  sandboxPhoneNumberId,
}: Readonly<{
  apiKey: Redacted.Redacted<string>;
  httpClient: HttpClient.HttpClient;
  sandboxPhoneNumberId: Option.Option<string>;
}>) => {
  const client = makeWhatsAppDelivery({
    deliveryMode: "bsuid",
    sandboxPhoneNumberId,
    outboundHttp: makeKapsoOutboundHttp({ apiKey, httpClient }),
  });

  return ({
    recipient,
    sandboxPhone,
    businessPhoneNumberId,
    text,
    correlationToken,
    confirmation,
  }: Readonly<{
    recipient: WhatsAppBusinessScopedUserId;
    sandboxPhone: Option.Option<E164PhoneNumber>;
    businessPhoneNumberId: WhatsAppBusinessPhoneNumberId;
    text: TranscriptText;
    confirmation: Parameters<WhatsAppDelivery["sendText"]>[0]["confirmation"];
    correlationToken: HostedDeliveryCorrelationToken;
  }>): ReturnType<WhatsAppDelivery["sendText"]> =>
    client.sendText({
      businessPhoneNumberId,
      destination: { recipient, sandboxPhone },
      text,
      opaqueCallbackData: Option.some(correlationToken),
      confirmation,
    });
};

export class HostedSender extends Context.Service<
  HostedSender,
  ReturnType<typeof makeHostedSender>
>()("@fidy/server/shell/channels/whatsapp/operations/HostedSender") {
  static readonly make = (
    input: Parameters<typeof makeHostedSender>[0]
  ): Effect.Effect<ReturnType<typeof makeHostedSender>> =>
    Effect.sync(() => makeHostedSender(input));

  static readonly layer = (
    input: Parameters<typeof makeHostedSender>[0]
  ): Layer.Layer<HostedSender> => Layer.effect(HostedSender, HostedSender.make(input));
}

type TemplateSendersService = Readonly<{
  insight: (configuration: unknown) => InsightTemplateSender;
  proactivity: (configuration: unknown) => ProactivityTemplateSender;
  weeklyQuestion: (configuration: unknown) => WeeklyQuestionSender;
  notice: (configuration: NoticeTemplateConfiguration) => NoticeTemplateSender;
}>;

export class TemplateSenders extends Context.Service<TemplateSenders, TemplateSendersService>()(
  "@fidy/server/shell/channels/whatsapp/operations/TemplateSenders"
) {
  static readonly make: Effect.Effect<TemplateSendersService, never, OutboundHttp> = Effect.map(
    Effect.service(OutboundHttp),
    (outboundHttp) => ({
      insight: (configuration: unknown) =>
        buildInsightTemplateSender({ configuration, outboundHttp }),
      proactivity: (configuration: unknown) =>
        buildProactivityTemplateSender({ configuration, outboundHttp }),
      weeklyQuestion: (configuration: unknown) =>
        buildWeeklyQuestionSender({ configuration, outboundHttp }),
      notice: (configuration: NoticeTemplateConfiguration) =>
        buildNoticeTemplateSender({ configuration, outboundHttp }),
    })
  );

  static readonly layer: Layer.Layer<TemplateSenders, never, OutboundHttp> = Layer.effect(
    this,
    this.make
  );
}
