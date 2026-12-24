import { Cause, Exit, Option, Predicate } from "effect";
import {
  type InsightTemplateUnavailable,
  type WhatsAppProviderMessageId,
  type WhatsAppSendFailed,
  type WhatsAppSentMessage,
} from "~/whatsapp/declarations";

type SendEvidence = Readonly<{
  certainty: "accepted" | "ambiguous" | "rejected";
  providerMessageId: Option.Option<WhatsAppProviderMessageId>;
}>;

export const sendEvidence = (
  sent: Exit.Exit<WhatsAppSentMessage, InsightTemplateUnavailable | WhatsAppSendFailed>
): SendEvidence => {
  if (Exit.isSuccess(sent)) {
    return {
      certainty: "accepted" as const,
      providerMessageId: Option.some(sent.value.messageEvidence.providerMessageId),
    };
  }

  const certainty = sent.cause.pipe(
    Cause.findErrorOption,
    Option.match({
      onNone: () => "ambiguous" as const,
      onSome: (failure) =>
        Predicate.isTagged(failure, "WhatsAppSendFailed")
          ? failure.deliveryCertainty
          : ("rejected" as const),
    })
  );

  return { certainty, providerMessageId: Option.none() };
};
