import type { TelemetryService } from "~/observability/declarations";
import type { CoreQueueHandler } from "./queue-contract";
import { dispatchCoreQueue } from "~/queue/internal/dispatch";
import { observeWorkerExecution } from "~/runtime/telemetry/telemetry";
import { Effect } from "effect";

export const coreQueue =
  (telemetry: TelemetryService): CoreQueueHandler =>
  (batch, environment) =>
    dispatchCoreQueue({ batch, environment }).pipe(
      observeWorkerExecution({ environment, telemetry, operation: "worker.core.queue" }),
      Effect.catchTag("QueueDeliveryUnavailable", ({ original }) => Effect.die(original)),
      Effect.orDie
    );
