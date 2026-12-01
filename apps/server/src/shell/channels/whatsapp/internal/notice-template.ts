import { Effect, Schema } from "effect";
import {
  InsightTemplateUnavailable,
  type NoticeTemplateConfiguration,
  type NoticeTemplateSender,
} from "~/shell/channels/whatsapp/contract";
import { type OutboundHttpService } from "~/shell/outbound-http/operations";
import { UnknownJsonString } from "~/shell/schema-codecs/contract";
import { sendKapsoMessage } from "./kapso-client";

export const buildNoticeTemplateSender = (
  input: Readonly<{
    configuration: NoticeTemplateConfiguration;
    outboundHttp: OutboundHttpService;
  }>
): NoticeTemplateSender => ({
  send: (request) =>
    Effect.gen(function* () {
      const template = input.configuration[request.template];

      const body = yield* Schema.encodeEffect(UnknownJsonString)({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        recipient: request.recipient,
        type: "template",
        biz_opaque_callback_data: request.correlationToken,
        template: { name: template.name, language: { code: template.language } },
      }).pipe(Effect.mapError((cause) => new InsightTemplateUnavailable({ cause })));

      return yield* sendKapsoMessage({
        outboundHttp: input.outboundHttp,
        businessPhoneNumberId: request.businessPhoneNumberId,
        body,
      });
    }),
});
