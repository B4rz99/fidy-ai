import { DateTime, Effect, Match, Option, Result, Schema } from "effect";
import { TranscriptText } from "~/agent/model.pure";
import type { UserId } from "~/identity/model.pure";
import {
  WhatsAppConsentAcceptance,
  type WhatsAppDirectMessage,
  type WhatsAppDirectSender,
  type WhatsAppInboundContent,
  WhatsAppLoginConfirmationPrompt,
} from "~/whatsapp/declarations";
import { PhoneSuffix } from "~/onboarding/declarations";
import { directoryName } from "~/directory/directory-contract";
import type {
  WhatsAppAuthenticatedInbound,
  WhatsAppIngressEnvironment,
} from "~/whatsapp/whatsapp-contract";
import {
  CallerAdmission,
  CallerAnswer,
  CallerInbound,
  CallerInboundContent,
  type CallerReplyKind,
  CallerReplySent,
  callerAdmissionUrl,
  callerReplySentUrl,
} from "~/onboarding/onboarding-contract";
import { whatsappConnectDisclosure, whatsappSignupDisclosure } from "~/consent/operations";

type Directory = Pick<Fetcher, "fetch">;

const maskedDigits = 4;

const invitations: Readonly<Record<"invitation" | "connection_invitation", TranscriptText>> = {
  invitation: TranscriptText.make(whatsappSignupDisclosure().text),
  connection_invitation: TranscriptText.make(whatsappConnectDisclosure().text),
};

const replyTexts: Readonly<
  Record<Exclude<CallerReplyKind, keyof typeof invitations>, TranscriptText>
> = {
  declined: TranscriptText.make(
    "Entendido, no creé tu cuenta. Si cambias de opinión, escríbeme cuando quieras."
  ),
  connection_declined: TranscriptText.make("Entendido, no conecté este WhatsApp."),
  code_refused: TranscriptText.make(
    "Ese código no sirve: ya se usó o venció. Crea uno nuevo en la web de Fidy con «Conectar WhatsApp»."
  ),
  phone_missing: TranscriptText.make(
    "No pude conectar este WhatsApp porque WhatsApp no me compartió su número, y lo necesito para que confirmes en la web de Fidy que es el tuyo."
  ),
  connection_expired: TranscriptText.make(
    "Tu código para conectar WhatsApp venció, así que no lo conecté. Crea uno nuevo en la web de Fidy con «Conectar WhatsApp»."
  ),
  already_connected: TranscriptText.make(
    "Este WhatsApp ya está conectado a una cuenta de Fidy, así que no lo conecté a otra."
  ),
  confirm_on_web: TranscriptText.make(
    "Listo. Vuelve a la web de Fidy y confirma que este es tu WhatsApp para terminar de conectarlo."
  ),
};

const other = (): typeof CallerInboundContent.Type => CallerInboundContent.cases.Other.make({});

const inboundContent = (content: WhatsAppInboundContent): typeof CallerInboundContent.Type =>
  Match.value(content).pipe(
    Match.tagsExhaustive({
      Text: ({ text }) => CallerInboundContent.cases.Text.make({ text }),
      ConsentChoice: () => CallerInboundContent.cases.Accept.make({}),
      ConfirmationNumberTap: ({ confirmation, number }) =>
        CallerInboundContent.cases.ConfirmationNumberTap.make({ confirmation, number }),
      Document: other,
      VoiceTranscript: other,
      UnusableVoiceTranscript: other,
      Image: other,
      Other: other,
    })
  );

const phoneSuffix = (
  inbound: WhatsAppAuthenticatedInbound
): Option.Option<typeof PhoneSuffix.Type> =>
  Option.flatMap(inbound.event.caller.phoneNumber, (phone) =>
    Schema.decodeOption(PhoneSuffix)(phone.slice(-maskedDigits))
  );

const warn = (
  operation: "callerReply" | "loginReply",
  outcome: string,
  reason: string | number
): Effect.Effect<void> =>
  Effect.logWarning({ component: "onboarding", operation, outcome, reason });

const retry = CallerAdmission.Answered({ outcome: "retry" });

const settled = CallerAdmission.Answered({ outcome: "settled" });

const recordReply = Effect.fn(function* (directory: Directory, sent: typeof CallerReplySent.Type) {
  const body = yield* Schema.encodeEffect(Schema.fromJsonString(CallerReplySent))(sent);

  const response = yield* Effect.tryPromise((signal) =>
    directory.fetch(callerReplySentUrl, { method: "POST", body, signal })
  );

  if (response.ok) return settled;
  yield* warn("callerReply", "send_not_recorded", response.status);

  return retry;
});

const contactOf = ({ event }: WhatsAppAuthenticatedInbound): WhatsAppDirectMessage["contact"] => ({
  recipient: event.caller.businessScopedUserId,
  sandboxPhone: event.caller.phoneNumber,
  businessPhoneNumberId: event.businessPhoneNumberId,
});

const loginReplyTexts = {
  approved: TranscriptText.make("Listo. Ya puedes volver a Fidy."),
  refused: TranscriptText.make("Listo, no permití el acceso."),
  limited: TranscriptText.make(
    "Hiciste varios intentos seguidos. Espera unos minutos y vuelve a intentarlo."
  ),
} as const;

const loginConfirmationText = (publicCode: string): TranscriptText =>
  TranscriptText.make(
    `Permitir el acceso a tu cuenta de Fidy en el dispositivo que muestra el código «${publicCode}». Toca el número que ves en esa pantalla.`
  );

const sendOnce = (
  send: WhatsAppDirectSender,
  message: WhatsAppDirectMessage
): Effect.Effect<CallerAdmission> =>
  send(message).pipe(
    Effect.catch(({ deliveryCertainty, safeReason }) =>
      warn(
        "loginReply",
        deliveryCertainty === "rejected" ? "reply_rejected" : "reply_uncertain",
        safeReason
      )
    ),
    Effect.as(settled)
  );

const sendReply = Effect.fn(function* (
  environment: WhatsAppIngressEnvironment,
  {
    inbound,
    directory,
    kind,
    send,
  }: Readonly<{
    inbound: WhatsAppAuthenticatedInbound;
    directory: Directory;
    kind: CallerReplyKind;
    send: WhatsAppDirectSender;
  }>
) {
  const reply =
    kind === "invitation" || kind === "connection_invitation"
      ? {
          text: invitations[kind],
          confirmation: Option.some(WhatsAppConsentAcceptance.make({})),
        }
      : { text: replyTexts[kind], confirmation: Option.none() };

  const sent = yield* Effect.result(send({ ...reply, contact: contactOf(inbound) }));

  const message = inbound.event.messageEvidence.providerMessageId;

  if (Result.isSuccess(sent)) {
    return yield* recordReply(directory, {
      inbound: message,
      outbound: Option.some(sent.success.messageEvidence.providerMessageId),
    });
  }

  if (sent.failure.deliveryCertainty !== "rejected") {
    yield* warn("callerReply", "reply_uncertain", sent.failure.safeReason);

    return retry;
  }

  yield* warn("callerReply", "reply_rejected", sent.failure.safeReason);

  return yield* recordReply(directory, { inbound: message, outbound: Option.none() });
});

const memberAdmission = (inbound: WhatsAppAuthenticatedInbound, user: UserId): CallerAdmission =>
  Match.value(inbound.event.content).pipe(
    Match.tag("ConsentChoice", () => settled),
    Match.tag("ConfirmationNumberTap", () => settled),
    Match.tag("Other", () => settled),
    Match.orElse((content) => CallerAdmission.Member({ user, content }))
  );

export const admitWhatsAppCaller = Effect.fn(
  function* (
    environment: WhatsAppIngressEnvironment,
    inbound: WhatsAppAuthenticatedInbound,
    send: WhatsAppDirectSender
  ) {
    if (environment.DIRECTORY === undefined) return retry;
    const { event } = inbound;

    const body = yield* Schema.encodeEffect(Schema.fromJsonString(CallerInbound))({
      caller: {
        portfolio: event.caller.businessPortfolioId,
        bsuid: event.caller.businessScopedUserId,
        endpoint: event.businessPhoneNumberId,
      },
      message: event.messageEvidence.providerMessageId,
      replyTo: event.replyToMessageId,
      content: inboundContent(event.content),
      phoneSuffix: phoneSuffix(inbound),
      occurredAt: DateTime.toEpochMillis(event.occurredAt),
      receivedAt: inbound.receivedAtMs,
    });

    const directory = environment.DIRECTORY.getByName(directoryName);

    const response = yield* Effect.tryPromise((signal) =>
      directory.fetch(callerAdmissionUrl, { method: "POST", body, signal })
    );

    if (!response.ok) return retry;

    const answer = yield* Schema.decodeUnknownEffect(CallerAnswer)(
      yield* Effect.tryPromise(() => response.json())
    );

    return yield* CallerAnswer.match(answer, {
      Routed: ({ user }) => Effect.succeed(memberAdmission(inbound, user)),
      Answered: ({ outcome }) => Effect.succeed(CallerAdmission.Answered({ outcome })),
      Reply: ({ kind }) => sendReply(environment, { inbound, directory, kind, send }),
      ConfirmLogin: ({ confirmation, publicCode, numbers }) =>
        sendOnce(send, {
          contact: contactOf(inbound),
          text: loginConfirmationText(publicCode),
          confirmation: Option.some(
            WhatsAppLoginConfirmationPrompt.make({ confirmation, numbers })
          ),
        }),
      LoginReply: ({ kind }) =>
        sendOnce(send, {
          contact: contactOf(inbound),
          text: loginReplyTexts[kind],
          confirmation: Option.none(),
        }),
    });
  },
  Effect.tapCause(Effect.logDebug),
  Effect.catchCause(() => Effect.succeed(retry))
);
