import type { SharedBindings } from "~/storage-bootstrap/storage-bootstrap-contract";
import type { CoreHttpEnvironment } from "~/core-http/core-http-contract";
import type { CoreQueueEnvironment } from "~/queue/queue-contract";
import { registeredConnectionInstitutionIds } from "~/connections/declarations";
import {
  ScheduledWorkFailed,
  completedCheckStatus,
  maintenanceName,
  watchdogUrl,
} from "~/maintenance/maintenance-contract";
import { inspectNativeQueues, sendCanary } from "~/runtime/operational-health/operational-health";
import { coreHttpHandler } from "~/core-http/core-http-runtime";
import { coreQueue } from "~/queue/queue-runtime";
import { Effect, Option, Result } from "effect";
import { type WorkerTelemetryEnvironment } from "~/runtime/telemetry/telemetry-contract";
import { cloudflareWorkerTelemetry, observeWorkerExecution } from "~/runtime/telemetry/telemetry";

export { Erasure } from "~/erasure-store/erasure-store-runtime";

export { Maintenance } from "~/maintenance/maintenance-runtime";

export { ConnectionSynchronizationWorkflow } from "~/connections/connections-runtime";

export { Directory } from "~/directory/directory-runtime";

export { UserStore } from "~/user-store/user-store-runtime";

export { BrowserPairingEmailWorkflowV1 } from "~/email-authentication/email-authentication-runtime";

export { OperationalCanaryWorkflowV1 } from "./operational-canary-workflow";

export {
  Pricing,
  BillingCollectionWorkflowV1,
  BillingRefundWorkflowV1,
} from "~/subscription/subscription-runtime";

export { ProactivityDeliveryWorkflow } from "~/insights/insights-runtime";

export { StatementExtractionWorkflowV1 } from "~/ingestion/ingestion-runtime";

type CoreEnvironment = CoreHttpEnvironment &
  CoreQueueEnvironment &
  WorkerTelemetryEnvironment &
  Parameters<typeof inspectNativeQueues>[0] &
  Partial<
    Readonly<{
      OPERATIONAL_CANARY_QUEUE: Queue;
      OPENAI_API_KEY: string;
      HOSTED_AI_MODEL: string;
    }>
  >;

type CoreWorker = Readonly<{
  fetch: (
    request: Request,
    environment: CoreEnvironment,
    context?: Pick<ExecutionContext, "waitUntil">
  ) => Promise<Response>;
  scheduled: (controller: ScheduledController, environment: CoreEnvironment) => Promise<void>;
  queue: (batch: MessageBatch<unknown>, environment: CoreEnvironment) => Promise<void>;
}>;

const maintenanceTick = (
  scheduledTime: number
): ((
  executor: NonNullable<SharedBindings["MAINTENANCE"]>,
  url: string
) => Effect.Effect<void, ScheduledWorkFailed>) =>
  Effect.fnUntraced(function* (executor: NonNullable<SharedBindings["MAINTENANCE"]>, url: string) {
    const response = yield* Effect.tryPromise({
      try: (signal) =>
        executor.getByName(maintenanceName).fetch(
          new Request(url, {
            method: "POST",
            headers: {
              "x-maintenance-scheduled-at": String(scheduledTime),
              "fidy-native-inspection": "1",
            },
            signal,
          })
        ),
      catch: () => scheduledFailure(),
    });

    if (response.status !== completedCheckStatus) return yield* scheduledFailure();
  });

const scheduledFailure = (): ScheduledWorkFailed =>
  new ScheduledWorkFailed({ cause: Option.none() });

export const makeCoreWorker = ({
  telemetry,
  institutions,
}: Parameters<typeof coreHttpHandler>[0]): CoreWorker => ({
  fetch: coreHttpHandler({ telemetry, institutions }),
  queue: (batch, environment) => Effect.runPromise(coreQueue(telemetry)(batch, environment)),
  scheduled: (controller, environment) =>
    Effect.gen(function* () {
      const tick = maintenanceTick(controller.scheduledTime);

      const results = yield* Effect.all(
        [
          inspectNativeQueues(environment).pipe(
            Effect.mapError((cause) => new ScheduledWorkFailed({ cause: Option.some(cause) }))
          ),
          environment.ASYNC_HEALTH_ENABLED === "enabled"
            ? Effect.tryPromise({
                try: (signal) => {
                  const queue = environment.OPERATIONAL_CANARY_QUEUE;

                  if (queue === undefined) {
                    return Promise.reject(Error("Missing operational canary Queue"));
                  }

                  return sendCanary({ queue, now: controller.scheduledTime, signal });
                },
                catch: () => scheduledFailure(),
              })
            : Effect.void,
          environment.MAINTENANCE === undefined
            ? Effect.logError({
                message:
                  "fidy.operational component=watchdog operation=maintenance state=unbound severity=critical",
              }).pipe(Effect.andThen(Effect.fail(scheduledFailure())))
            : tick(environment.MAINTENANCE, watchdogUrl).pipe(
                Effect.tapError(() =>
                  Effect.logError({
                    message:
                      "fidy.operational component=watchdog operation=maintenance state=unavailable severity=critical",
                  })
                )
              ),
        ],
        { concurrency: 3, mode: "result" }
      );

      if (results.some(Result.isFailure)) return yield* scheduledFailure();
    }).pipe(
      (work) =>
        observeWorkerExecution(work, {
          environment,
          telemetry,
          operation: "worker.core.scheduled",
        }),
      Effect.runPromise
    ),
});

export default makeCoreWorker({
  telemetry: cloudflareWorkerTelemetry,
  institutions: registeredConnectionInstitutionIds,
});
