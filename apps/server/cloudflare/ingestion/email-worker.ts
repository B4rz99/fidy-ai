import type { TelemetryService } from "../../src/shell/observability/contract";
import type { ForwardedEmailMessage, NativeEmailEnvironment } from "./contract";
import { receiveForwardedEmail } from "./runtime";
import {
  cloudflareWorkerTelemetry,
  observeWorkerExecution,
  workerRelease,
} from "../runtime/telemetry/operations";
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
