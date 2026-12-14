import { receiveEmail } from "./internal/email-capture/reception";

import { type ForwardedEmailMessage, type NativeEmailEnvironment } from "./contract";

import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { Effect } from "effect";

import {
  cloudflareWorkerTelemetry,
  observeWorkerPromise,
  workTraceParent,
  workerRelease,
} from "../runtime/telemetry/operations";
import { runStatementExtractionWorkflow } from "./internal/statement-delivery";

export { isStatementExtractionWork } from "./internal/statement-delivery";

export { isForwardedEmailWork } from "./internal/forwarded-email-delivery";

export {
  receiveNativeStatementExtraction,
  runStatementExtractionWorkflow as executeStatementExtraction,
} from "./internal/statement-delivery";

export { receiveForwardedEmailWork } from "./internal/forwarded-email-delivery";

export { admitLocalDocument } from "./internal/local-document";

export { localPendingStatement, localStatementActivity } from "./internal/local-statement-work";

export {
  recoverIngestion as recoverLocalIngestion,
  repairIngestionAlarm as repairLocalIngestionAlarm,
} from "./internal/local-retention";

export { serveEmailCapture } from "./internal/email-capture/serve";

export { drainIngestion as drainLocalIngestion } from "./internal/drain-originals";

export { reviewRequest as handleSampleReview } from "./internal/sample-operator";

export { reviewLocal as localSampleReview } from "./internal/sample-review";

export { admitLocalMedia } from "./internal/local-media";

type StatementCoordinator = Readonly<{ getByName: (name: string) => Pick<Fetcher, "fetch"> }>;

export class StatementExtractionWorkflowV1 extends WorkflowEntrypoint<
  Readonly<{ USER_STORE: StatementCoordinator }>,
  unknown
> {
  run(event: WorkflowEvent<unknown>, step: WorkflowStep): Promise<void> {
    return observeWorkerPromise(
      () =>
        runStatementExtractionWorkflow({
          payload: event.payload,
          coordinator: this.env.USER_STORE,
          activity: (name, options, run) => step.do(name, options, run),
        }),
      {
        environment: workerRelease(this.env),
        telemetry: cloudflareWorkerTelemetry,
        operation: "workflow.statementExtraction",
        parent: workTraceParent(event.payload),
      }
    );
  }
}

export const receiveForwardedEmail = ({
  message,
  environment,
}: Readonly<{
  message: ForwardedEmailMessage;
  environment: NativeEmailEnvironment;
}>): ReturnType<typeof receiveEmail> =>
  receiveEmail(message, environment).pipe(Effect.withSpan("forwarded-email.receive"));
