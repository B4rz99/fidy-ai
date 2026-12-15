import {
  checkLoginMailbox,
  startLoginEmail,
} from "~/email-authentication/internal/login-admission";
import { verifyLoginEmail } from "~/email-authentication/internal/login-completion";

import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { Effect, Layer, ManagedRuntime, Option, Schema } from "effect";
import {
  NativeLoginEmailWork,
  loginCheckUrl,
  loginDeliverUrl,
  loginStartUrl,
  loginVerifyUrl,
} from "./email-authentication-contract";
import {
  deliverLoginEmail as deliverLogin,
  runLoginDelivery,
} from "~/email-authentication/internal/login-delivery";
import {
  cloudflareWorkerTelemetry,
  observeWorkerPromise,
  workTraceParent,
  workerRelease,
} from "../../cloudflare/runtime/telemetry/operations";

export { isBrowserPairingEmailWork } from "~/email-authentication/internal/browser-pairing-workflow";

export { isEmailReplacementWork } from "~/email-authentication/internal/replacement-workflow";

export {
  offerLoginEmail,
  repairLoginAlarm,
  startLoginWorkflow,
} from "~/email-authentication/internal/login-delivery";

export { deliverPendingReplacement } from "~/email-authentication/internal/native-mail-delivery";

export const localLoginEmailRequest = Effect.fn(function* ({
  request,
  environment,
  storage,
  owns,
}: Readonly<{
  request: Request;
  environment: { DIRECTORY: DurableObjectNamespace; RESEND_API_KEY: string };
  storage: DurableObjectStorage;
  owns: (id: string) => boolean;
}>) {
  switch (request.url) {
    case loginCheckUrl:
      return yield* checkLoginMailbox(request, owns);
    case loginStartUrl:
      return yield* startLoginEmail({ request, directory: environment.DIRECTORY, storage, owns });
    case loginVerifyUrl:
      return yield* verifyLoginEmail(request, owns);
    case loginDeliverUrl:
      return yield* deliverLogin(request, environment, owns);
    default:
      return new Response(null, { status: 404 });
  }
});

const deliveryRuntime = ManagedRuntime.make(Layer.empty);

export class BrowserPairingEmailWorkflowV1 extends WorkflowEntrypoint<
  { USER_STORE: DurableObjectNamespace },
  unknown
> {
  run(event: WorkflowEvent<unknown>, step: WorkflowStep): Promise<void> {
    const work = Schema.decodeUnknownOption(NativeLoginEmailWork)(event.payload);

    if (Option.isNone(work)) return Promise.resolve();

    return observeWorkerPromise(
      () =>
        step.do("send-browser-pairing-email-v2", { retries: { limit: 0, delay: "1 second" } }, () =>
          deliveryRuntime.runPromise(runLoginDelivery(this.env.USER_STORE, work.value))
        ),
      {
        environment: workerRelease(this.env),
        telemetry: cloudflareWorkerTelemetry,
        operation: "workflow.browserPairingEmail",
        parent: workTraceParent(event.payload),
      }
    );
  }
}
