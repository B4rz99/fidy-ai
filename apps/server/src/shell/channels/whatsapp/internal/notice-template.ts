import { Effect } from "effect";
import {
  InsightTemplateUnavailable,
  type NoticeTemplateConfiguration,
  type NoticeTemplateSender,
} from "~/shell/channels/whatsapp/contract";
import { type OutboundHttpService } from "~/shell/outbound-http/operations";
import { sendKapsoMessage, templateMessage } from "./kapso-client";

export const buildNoticeTemplateSender = (
  input: Readonly<{
    configuration: NoticeTemplateConfiguration;
    outboundHttp: OutboundHttpService;
  }>
): NoticeTemplateSender => ({
  send: (request) =>
    Effect.gen(function* () {
      const template = input.configuration[request.template];

      const body = yield* templateMessage({
        recipient: request.recipient,
        correlationToken: request.correlationToken,
        template: { name: template.name, language: template.language, components: [] },
      }).pipe(Effect.mapError((cause) => new InsightTemplateUnavailable({ cause })));

      return yield* sendKapsoMessage({
        outboundHttp: input.outboundHttp,
        businessPhoneNumberId: request.businessPhoneNumberId,
        body,
      });
    }),
});
