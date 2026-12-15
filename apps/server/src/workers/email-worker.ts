import type { TelemetryService } from "~/observability/declarations";
import type { ForwardedEmailMessage, NativeEmailEnvironment } from "~/ingestion/ingestion-contract";
import { receiveForwardedEmail } from "~/ingestion/ingestion-runtime";
import {
  cloudflareWorkerTelemetry,
  observeWorkerExecution,
  workerRelease,
} from "~/runtime/telemetry/telemetry";
import { Effect } from "effect";

type EmailWorker = Readonly<{
  email: (message: ForwardedEmailMessage, environment: NativeEmailEnvironment) => Promise<void>;
}>;

export const makeEmailWorker = (telemetry: TelemetryService): EmailWorker => ({
  email: (message, environment) =>
    receiveForwardedEmail({ message, environment }).pipe(
      observeWorkerExecution({
        telemetry,
        environment: workerRelease(environment),
        operation: "worker.email.receive",
      }),
      Effect.runPromise
    ),
});

export default makeEmailWorker(cloudflareWorkerTelemetry);
