import { HostedTurnConfirmation } from "~/agent/declarations";
import { Config, Context, Data, DateTime, Effect, Layer, Option, Predicate, Schema } from "effect";
import { type WhatsAppBusinessScopedUserId } from "~/identity/model.pure";
import { type TranscriptText } from "~/agent/model.pure";
import {
  type DisclosureDeliveryCorrelationToken,
  type DisclosureDeliveryFailureReason,
  type HostedDeliveryCorrelationToken,
  type WhatsAppDelivery,
  type WhatsAppDeliveryCertainty,
  WhatsAppProviderMessageId,
  WhatsAppSendFailed,
  type WhatsAppSentMessage,
  consentAcceptanceButtonId,
} from "~/whatsapp/declarations";
import { TelemetryHttpStatus } from "~/observability/declarations";
import { type OutboundHttpFailure, OutboundHttpRequest } from "~/outbound-http/declarations";
import { OutboundHttp, type OutboundHttpService } from "~/outbound-http/operations";
import {
  firstServerErrorStatus,
  forbiddenStatus,
  lastServerErrorStatus,
  okStatus,
  requestTimeoutStatus,
  tooManyRequestsStatus,
  unauthorizedStatus,
} from "~/public-http/declarations";
import { UnknownJsonString } from "~/schema-codecs/declarations";
import { classifyKapsoMetaFailureCode } from "./kapso-failure";
import { confirmationNumberButtonId } from "./confirmation-number-button";

const maximumReplyButtonBodyLength = 1024;

const kapsoRequestTimeoutMilliseconds = 14_000;

const firstNonSuccessStatus = 300;

const isSuccessfulStatus = (status: number): boolean =>
  status >= okStatus && status < firstNonSuccessStatus;

class KapsoInvalidResponse extends Data.TaggedError("KapsoInvalidResponse")<{
  readonly deliveryCertainty: WhatsAppDeliveryCertainty;
  readonly responseStatus: Option.Option<TelemetryHttpStatus>;
}> {}

const rejected = (
  safeReason: DisclosureDeliveryFailureReason,
  automaticRetry = false,
  responseStatus: Option.Option<TelemetryHttpStatus> = Option.none()
): WhatsAppSendFailed =>
  new WhatsAppSendFailed({
    safeReason,
    deliveryCertainty: "rejected",
    automaticRetry,
    responseStatus,
  });

const ambiguous = (
  safeReason: DisclosureDeliveryFailureReason,
  responseStatus: Option.Option<TelemetryHttpStatus> = Option.none()
): WhatsAppSendFailed =>
  new WhatsAppSendFailed({
    safeReason,
    deliveryCertainty: "ambiguous",
    automaticRetry: false,
    responseStatus,
  });

const invalidKapsoResponse = (
  responseStatus: Option.Option<TelemetryHttpStatus>,
  deliveryCertainty: WhatsAppDeliveryCertainty
): KapsoInvalidResponse => new KapsoInvalidResponse({ deliveryCertainty, responseStatus });

const SendResponse = Schema.Struct({
  messaging_product: Schema.Literal("whatsapp"),
  messages: Schema.Tuple([Schema.Struct({ id: WhatsAppProviderMessageId })]),
});

const MetaFailureResponse = Schema.Struct({
  error: Schema.Struct({ code: Schema.Finite }),
});

const KapsoFailureResponse = Schema.Struct({ error: Schema.String });

const classifyFailureBody = (
  body: unknown,
  responseStatus: TelemetryHttpStatus
): WhatsAppSendFailed => {
  const status = Option.some(responseStatus);
  const metaFailure = Schema.decodeUnknownOption(MetaFailureResponse)(body);

  if (Option.isSome(metaFailure)) {
    const disposition = classifyKapsoMetaFailureCode(metaFailure.value.error.code);

    return rejected(disposition.safeReason, disposition.automaticRetry, status);
  }

  const kapsoFailure = Schema.decodeUnknownOption(KapsoFailureResponse)(body);

  if (
    Option.isSome(kapsoFailure) &&
    [
      "sandbox numbers do not support bsuid recipients",
      "bsuid recipients are not supported in sandbox mode",
    ].includes(kapsoFailure.value.error.toLowerCase())
  ) {
    return rejected("sandbox_bsuid_unsupported", false, status);
  }

  return rejected("invalid_response", false, status);
};

const classifyHttpStatus = (status: TelemetryHttpStatus): Option.Option<WhatsAppSendFailed> => {
  const responseStatus = Option.some(status);

  if (status === unauthorizedStatus || status === forbiddenStatus) {
    return Option.some(rejected("authentication_failed", false, responseStatus));
  }

  if (status === requestTimeoutStatus) return Option.some(ambiguous("timeout", responseStatus));

  if (status === tooManyRequestsStatus) {
    return Option.some(rejected("rate_limited", true, responseStatus));
  }

  if (status >= firstServerErrorStatus && status <= lastServerErrorStatus) {
    return Option.some(ambiguous("provider_unavailable", responseStatus));
  }

  return Option.none();
};

type KapsoDeliveryMode = "bsuid" | "sandbox-phone";

type KapsoSendInput = Parameters<WhatsAppDelivery["sendText"]>[0];

type KapsoRecipientAddress =
  | Readonly<{ recipient: WhatsAppBusinessScopedUserId }>
  | Readonly<{ to: string }>;

const resolveRecipientAddress = (
  deliveryMode: KapsoDeliveryMode,
  destination: KapsoSendInput["destination"]
): Effect.Effect<KapsoRecipientAddress, WhatsAppSendFailed> =>
  deliveryMode === "bsuid"
    ? Effect.succeed({ recipient: destination.recipient })
    : Option.match(destination.sandboxPhone, {
        onNone: () => Effect.fail(rejected("invalid_recipient")),
        onSome: (phoneNumber) => Effect.succeed({ to: phoneNumber.slice(1) }),
      });

type ReplyButton = Readonly<{ id: string; title: string }>;

type Confirmation =
  KapsoSendInput["confirmation"] extends Option.Option<infer Button> ? Button : never;

const replyButtonsOf = (
  button: Confirmation
): Effect.Effect<ReadonlyArray<ReplyButton>, WhatsAppSendFailed> => {
  if (Predicate.isTagged(button, "ConsentAcceptance")) {
    return Effect.succeed([{ id: consentAcceptanceButtonId, title: "Acepto" }]);
  }

  if (Predicate.isTagged(button, "LoginConfirmationPrompt")) {
    return Effect.succeed(
      button.numbers.map((number) => ({
        id: confirmationNumberButtonId({ confirmation: button.confirmation, number }),
        title: String(number),
      }))
    );
  }

  return Schema.is(HostedTurnConfirmation)(button)
    ? Effect.succeed([{ id: button.command, title: "Confirmar" }])
    : Effect.fail(rejected("invalid_response"));
};

const encodeTextMessage = ({
  address,
  text,
  opaqueCallbackData,
  confirmation,
}: Readonly<{
  address: KapsoRecipientAddress;
  text: TranscriptText;
  opaqueCallbackData: Option.Option<
    DisclosureDeliveryCorrelationToken | HostedDeliveryCorrelationToken
  >;
  confirmation: Option.Option<ReadonlyArray<ReplyButton>>;
}>): Effect.Effect<string> =>
  Schema.encodeEffect(UnknownJsonString)({
    messaging_product: "whatsapp",
    recipient_type: "individual",
    ...address,
    ...Option.match(confirmation, {
      onNone: () => ({ type: "text", text: { body: text } }),
      onSome: (buttons) => ({
        type: "interactive",
        interactive: {
          type: "button",
          body: { text },
          action: { buttons: buttons.map((reply) => ({ type: "reply", reply })) },
        },
      }),
    }),
    ...Option.match(opaqueCallbackData, {
      onNone: () => ({}),
      onSome: (value) => ({ biz_opaque_callback_data: value }),
    }),
  }).pipe(Effect.orDie);

const classifyTransportError = (error: KapsoInvalidResponse): WhatsAppSendFailed =>
  error.deliveryCertainty === "rejected"
    ? rejected("invalid_response", false, error.responseStatus)
    : ambiguous("invalid_response", error.responseStatus);

const mapExternalKapsoFailure = (failure: OutboundHttpFailure): WhatsAppSendFailed => {
  if (failure.reason === "transport-failed") return ambiguous("provider_unavailable");

  const responseStatus = Option.flatMap(
    failure.responseStatus,
    Schema.decodeOption(TelemetryHttpStatus)
  );

  const deliveryCertainty = Option.exists(responseStatus, isSuccessfulStatus)
    ? "ambiguous"
    : "rejected";

  return classifyTransportError(invalidKapsoResponse(responseStatus, deliveryCertainty));
};

const decodeSentMessage = (
  responseBody: unknown,
  responseStatus: TelemetryHttpStatus
): Effect.Effect<WhatsAppSentMessage, WhatsAppSendFailed> =>
  Effect.gen(function* () {
    const decoded = yield* Schema.decodeUnknownEffect(SendResponse)(responseBody).pipe(
      Effect.mapError(() => ambiguous("invalid_response", Option.some(responseStatus)))
    );

    return {
      messageEvidence: {
        channel: "whatsapp",
        provider: "kapso",
        providerMessageId: decoded.messages[0].id,
      },
      sentAt: yield* DateTime.now,
      responseStatus,
    } satisfies WhatsAppSentMessage;
  });

export const makeWhatsAppDelivery = ({
  deliveryMode,
  outboundHttp,
  sandboxPhoneNumberId,
}: Readonly<{
  deliveryMode: KapsoDeliveryMode;
  outboundHttp: OutboundHttpService;
  sandboxPhoneNumberId: Option.Option<string>;
}>): WhatsAppDelivery => {
  const sendText = Effect.fn("Kapso.sendText")(function* (input: KapsoSendInput) {
    const address = yield* resolveRecipientAddress(
      Option.contains(sandboxPhoneNumberId, input.businessPhoneNumberId)
        ? "sandbox-phone"
        : deliveryMode,
      input.destination
    );

    const buttons = yield* Option.match(input.confirmation, {
      onNone: () => Effect.succeedNone,
      onSome: (confirmation) => Effect.asSome(replyButtonsOf(confirmation)),
    });

    if (Option.isSome(buttons) && input.text.length > maximumReplyButtonBodyLength) {
      return yield* rejected("invalid_response");
    }

    const body = yield* encodeTextMessage({
      address,
      text: input.text,
      opaqueCallbackData: input.opaqueCallbackData,
      confirmation: buttons,
    });

    return yield* sendKapsoMessage({
      outboundHttp,
      businessPhoneNumberId: input.businessPhoneNumberId,
      body,
    });
  });

  return KapsoClient.of({ sendText });
};

export const templateMessage = (
  input: Readonly<{
    recipient: string;
    correlationToken: string;
    template: Readonly<{
      name: string;
      language: string;
      components: ReadonlyArray<unknown>;
    }>;
  }>
): Effect.Effect<string, Schema.SchemaError> => {
  const template = {
    name: input.template.name,
    language: { code: input.template.language },
  };

  const body = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    recipient: input.recipient,
    type: "template",
    biz_opaque_callback_data: input.correlationToken,
    template:
      input.template.components.length === 0
        ? template
        : { ...template, components: input.template.components },
  };

  return Schema.encodeEffect(UnknownJsonString)(body);
};

export const sendKapsoMessage = ({
  outboundHttp,
  businessPhoneNumberId,
  body,
}: Readonly<{
  outboundHttp: OutboundHttpService;
  businessPhoneNumberId: KapsoSendInput["businessPhoneNumberId"];
  body: string;
}>): Effect.Effect<WhatsAppSentMessage, WhatsAppSendFailed> =>
  Effect.gen(function* () {
    const response = yield* outboundHttp
      .execute(OutboundHttpRequest.KapsoMessages({ businessPhoneNumberId, body }))
      .pipe(Effect.mapError(mapExternalKapsoFailure));

    const decodedStatus = Schema.decodeOption(TelemetryHttpStatus)(response.status);
    const responseText = new TextDecoder().decode(response.body);

    if (Option.isNone(decodedStatus)) return yield* rejected("invalid_response");
    const responseStatus = decodedStatus.value;

    if (responseStatus === forbiddenStatus) {
      const body = Schema.decodeOption(UnknownJsonString)(responseText);

      if (Option.isSome(body)) {
        const failure = classifyFailureBody(body.value, responseStatus);

        if (failure.safeReason === "sandbox_bsuid_unsupported") return yield* failure;
      }
    }

    const statusFailure = classifyHttpStatus(responseStatus);

    if (Option.isSome(statusFailure)) return yield* statusFailure.value;

    const responseBody = yield* Schema.decodeEffect(UnknownJsonString)(responseText).pipe(
      Effect.mapError(() =>
        isSuccessfulStatus(response.status)
          ? ambiguous("invalid_response", Option.some(responseStatus))
          : rejected("invalid_response", false, Option.some(responseStatus))
      )
    );

    if (!isSuccessfulStatus(response.status)) {
      return yield* classifyFailureBody(responseBody, responseStatus);
    }

    return yield* decodeSentMessage(responseBody, responseStatus);
  }).pipe(
    Effect.timeoutOrElse({
      duration: `${kapsoRequestTimeoutMilliseconds} millis`,
      orElse: () => Effect.fail(ambiguous("timeout")),
    })
  );

export class KapsoClient extends Context.Service<KapsoClient, WhatsAppDelivery>()(
  "@fidy/server/whatsapp/internal/kapso-client/KapsoClient"
) {
  static readonly make = Effect.gen(function* () {
    const outboundHttp = yield* OutboundHttp;

    const deliveryMode = yield* Config.Literals(
      ["bsuid", "sandbox-phone"],
      "WHATSAPP_DELIVERY_MODE"
    ).pipe(Config.withDefault("bsuid"));

    return makeWhatsAppDelivery({
      deliveryMode,
      outboundHttp,
      sandboxPhoneNumberId: Option.none(),
    });
  });

  static readonly layer = Layer.effect(this, this.make);
}
