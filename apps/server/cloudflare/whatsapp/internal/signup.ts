import { DateTime, Effect, Option, Predicate, Redacted, Result, Schema } from "effect";
import { HttpClient } from "effect/http";
import {
  WhatsAppConsentAcceptance,
  type WhatsAppInboundContent,
  type WhatsAppInboundEvent,
} from "../../../src/shell/channels/whatsapp/contract";
import {
  type WhatsAppDirectMessage,
  whatsAppDirectSender,
} from "../../../src/shell/channels/whatsapp/runtime";
import { TranscriptText } from "../../../src/core/agent/contract";
import { whatsappSignupDisclosure } from "../../../src/shell/consent/operations";
import {
  WhatsAppBootstrapMessage,
  WhatsAppSignupReply,
  WhatsAppSignupSent,
  WhatsAppWelcomeSent,
  directoryName,
  whatsappBootstrapUrl,
  whatsappSignupSentUrl,
  whatsappWelcomeSentUrl,
} from "../../directory/contract";
import type { WhatsAppAuthenticatedInbound, WhatsAppIngressEnvironment } from "../contract";

const okStatus = 200;

const noContentStatus = 204;

const unavailableStatus = 503;

const declinedText = TranscriptText.make(
  "Entendido, no creé tu cuenta. Si cambias de opinión, escríbeme cuando quieras."
);

const welcomeText = TranscriptText.make(
  "¡Listo! Ya tienes tu cuenta en Fidy. Cuéntame tus gastos como se los contarías a un amigo y yo los registro.\n\nPrueba: *almuerzo 25 mil*"
);

type Directory = Pick<Fetcher, "fetch">;

const SignupContent = WhatsAppBootstrapMessage.fields.content.pipe(Schema.toTaggedUnion("_tag"));

const signupContent = (content: WhatsAppInboundContent): typeof SignupContent.Type => {
  if (Predicate.isTagged(content, "Text")) {
    return SignupContent.cases.Text.make({ text: content.text });
  }

  if (Predicate.isTagged(content, "ConsentChoice")) {
    return SignupContent.cases.ConsentChoice.make({ choice: content.choice });
  }

  return SignupContent.cases.Media.make({});
};

const makeSender = Effect.fn(function* (environment: WhatsAppIngressEnvironment) {
  const send = whatsAppDirectSender({
    apiKey: Redacted.make(environment.KAPSO_API_KEY),
    httpClient: yield* HttpClient.HttpClient,
    sandboxPhoneNumberId: Option.fromNullishOr(environment.WHATSAPP_SANDBOX_PHONE_NUMBER_ID),
  });

  return (
    event: WhatsAppInboundEvent,
    reply: Omit<WhatsAppDirectMessage, "contact">
  ): ReturnType<typeof send> =>
    send({
      ...reply,
      contact: {
        recipient: event.caller.businessScopedUserId,
        sandboxPhone: event.caller.phoneNumber,
        businessPhoneNumberId: event.businessPhoneNumberId,
      },
    });
});

const signupWarning = (outcome: string, reason: string | number): Effect.Effect<void> =>
  Effect.logWarning({ component: "whatsapp-signup", outcome, reason });

const recorded = Effect.fn(function* (directory: Directory, url: string, body: string) {
  const response = yield* Effect.tryPromise((signal) =>
    directory.fetch(url, { method: "POST", body, signal })
  );

  if (response.ok) return new Response(null, { status: okStatus });
  yield* signupWarning("send_not_recorded", response.status);

  return new Response(null, { status: unavailableStatus });
});

const recordSend = Effect.fn(function* (
  directory: Directory,
  sent: typeof WhatsAppSignupSent.Type
) {
  const body = yield* Schema.encodeEffect(Schema.fromJsonString(WhatsAppSignupSent))(sent);

  return yield* recorded(directory, whatsappSignupSentUrl, body);
});

const answerCaller = Effect.fn(function* (
  environment: WhatsAppIngressEnvironment,
  { event, directory }: Readonly<{ event: WhatsAppInboundEvent; directory: Directory }>,
  { exchange, kind }: Readonly<{ exchange: string; kind: "invitation" | "declined" }>
) {
  const send = yield* makeSender(environment);

  const reply =
    kind === "invitation"
      ? {
          text: TranscriptText.make(whatsappSignupDisclosure().text),
          confirmation: Option.some(WhatsAppConsentAcceptance.make({})),
        }
      : { text: declinedText, confirmation: Option.none() };

  const sent = yield* Effect.result(send(event, reply));
  const inbound = event.messageEvidence.providerMessageId;

  if (Result.isSuccess(sent)) {
    const outbound = sent.success.messageEvidence.providerMessageId;

    return yield* recordSend(directory, { exchange, inbound, outbound });
  }

  if (sent.failure.deliveryCertainty !== "rejected") {
    yield* signupWarning("reply_uncertain", sent.failure.safeReason);

    return new Response(null, { status: unavailableStatus });
  }

  yield* signupWarning("reply_rejected", sent.failure.safeReason);

  return yield* recordSend(directory, { exchange, inbound, outbound: null });
});

const welcome = Effect.fn(function* (
  environment: WhatsAppIngressEnvironment,
  { event, directory }: Readonly<{ event: WhatsAppInboundEvent; directory: Directory }>,
  exchange: string
) {
  const send = yield* makeSender(environment);

  const sent = yield* Effect.result(
    send(event, { text: welcomeText, confirmation: Option.none() })
  );

  if (Result.isSuccess(sent)) {
    const body = yield* Schema.encodeEffect(Schema.fromJsonString(WhatsAppWelcomeSent))({
      exchange,
      outbound: sent.success.messageEvidence.providerMessageId,
    });

    return yield* recorded(directory, whatsappWelcomeSentUrl, body);
  }

  if (sent.failure.deliveryCertainty !== "rejected") {
    yield* signupWarning("welcome_uncertain", sent.failure.safeReason);

    return new Response(null, { status: unavailableStatus });
  }

  yield* signupWarning("welcome_rejected", sent.failure.safeReason);

  return new Response(null, { status: okStatus });
});

export const routeWhatsAppSignup = Effect.fn(
  function* (environment: WhatsAppIngressEnvironment, inbound: WhatsAppAuthenticatedInbound) {
    const { event } = inbound;

    if (environment.DIRECTORY === undefined) {
      return new Response(null, { status: unavailableStatus });
    }

    const body = yield* Schema.encodeEffect(Schema.fromJsonString(WhatsAppBootstrapMessage))({
      portfolio: event.caller.businessPortfolioId,
      bsuid: event.caller.businessScopedUserId,
      endpoint: event.businessPhoneNumberId,
      message: event.messageEvidence.providerMessageId,
      digest: inbound.digest,
      replyTo: Option.getOrNull(event.replyToMessageId),
      content: signupContent(event.content),
      receivedAt: inbound.receivedAtMs,
      occurredAt: DateTime.toEpochMillis(event.occurredAt),
    });

    const directory = environment.DIRECTORY.getByName(directoryName);

    const response = yield* Effect.tryPromise((signal) =>
      directory.fetch(whatsappBootstrapUrl, { method: "POST", body, signal })
    );

    if (!response.ok || response.status === noContentStatus) {
      return new Response(null, { status: response.ok ? okStatus : response.status });
    }

    const reply = yield* Schema.decodeUnknownEffect(WhatsAppSignupReply)(
      yield* Effect.tryPromise(() => response.json())
    );

    return yield* WhatsAppSignupReply.match(reply, {
      Routed: ({ userId }) => Effect.succeed(userId),
      Created: ({ exchange }) => welcome(environment, { event, directory }, exchange),
      Answer: (answer) => answerCaller(environment, { event, directory }, answer),
    });
  },
  Effect.tapCause(Effect.logDebug),
  Effect.catchCause(() => Effect.succeed(new Response(null, { status: unavailableStatus })))
);
