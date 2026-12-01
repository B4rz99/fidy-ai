import { Context, Effect, Layer, Option, Redacted, Result } from "effect";
import { HttpClient } from "effect/http";
import type { TranscriptText } from "../../../src/core/agent/contract";
import type { UserId } from "../../../src/core/identity/contract";
import { whatsAppDirectSender } from "../../../src/shell/channels/whatsapp/runtime";
import { OutboundHttpLive } from "../../outbound-http/runtime";
import type { WhatsAppNoticeEnvironment } from "../contract";
import { latestWhatsAppContact } from "./whatsapp-contact";

export type WhatsAppNoticeComponent = "agent" | "forwarded-email" | "gmail-forwarding";

export const sendWhatsAppNotice = Effect.fn(function* (
  input: Readonly<{
    user: UserId;
    text: TranscriptText;
    env: WhatsAppNoticeEnvironment;
    component: WhatsAppNoticeComponent;
  }>
) {
  const contact = yield* latestWhatsAppContact(input.user);

  if (Option.isNone(contact)) {
    yield* Effect.logWarning({
      component: input.component,
      outcome: "notice_not_sent",
      reason: "no_whatsapp_contact",
    });

    return;
  }

  const sent = yield* Effect.scoped(
    Effect.flatMap(Layer.build(OutboundHttpLive), (clients) =>
      whatsAppDirectSender({
        apiKey: Redacted.make(input.env.KAPSO_API_KEY),
        httpClient: Context.get(clients, HttpClient.HttpClient),
        sandboxPhoneNumberId: Option.fromUndefinedOr(input.env.WHATSAPP_SANDBOX_PHONE_NUMBER_ID),
      })({
        contact: {
          recipient: contact.value.bsuid,
          sandboxPhone: contact.value.sandbox_phone,
          businessPhoneNumberId: contact.value.endpoint,
        },
        text: input.text,
        confirmation: Option.none(),
      })
    )
  ).pipe(Effect.result);

  if (Result.isFailure(sent)) {
    yield* Effect.logWarning({
      component: input.component,
      outcome: "notice_not_sent",
      reason: sent.failure.safeReason,
    });
  }
});
