import { Effect, Schema } from "effect";
import {
  InsightTemplateUnavailable,
  type ProviderLinkTemplateConfiguration,
  type ProviderLinkTemplateSender,
} from "~/shell/channels/whatsapp/contract";
import { type OutboundHttpService } from "~/shell/outbound-http/operations";
import { UnknownJsonString } from "~/shell/schema-codecs/contract";
import { sendKapsoMessage } from "./kapso-client";

export const buildProviderLinkTemplateSender = (
  input: Readonly<{
    configuration: ProviderLinkTemplateConfiguration;
    outboundHttp: OutboundHttpService;
  }>
): ProviderLinkTemplateSender => ({
  send: (request) =>
    Effect.gen(function* () {
      const body = yield* Schema.encodeEffect(UnknownJsonString)({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        recipient: request.recipient,
        type: "template",
        biz_opaque_callback_data: request.correlationToken,
        template: {
          name: input.configuration.name,
          language: { code: input.configuration.language },
        },
      }).pipe(Effect.mapError((cause) => new InsightTemplateUnavailable({ cause })));

      return yield* sendKapsoMessage({
        outboundHttp: input.outboundHttp,
        businessPhoneNumberId: request.businessPhoneNumberId,
        body,
      });
    }),
});
