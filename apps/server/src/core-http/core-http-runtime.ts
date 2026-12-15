import { bancolombiaSandboxAdmission } from "~/bancolombia-authentication/bancolombia-authentication-runtime";
import { ConnectionSandboxAdmission } from "~/connections/connections-contract";
import {
  ConnectionInstitutions,
  type registeredConnectionInstitutionIds,
} from "~/connections/declarations";

import type { CoreRejectionBoundary } from "~/runtime/operational-health/operational-health-contract";
import { coreRejectionObserver } from "~/runtime/operational-health/operational-health-runtime";
import { OutboundHttpLive } from "~/outbound-http/outbound-http-runtime";
import { FetchHttpClient, HttpClient } from "effect/http";
import { Clock, Context, Effect, Layer, ManagedRuntime, Option } from "effect";
import { decodeTraceParent } from "~/observability/operations";
import { workerInternalTraceHeader } from "~/runtime/telemetry/telemetry-contract";
import type { TelemetryService } from "~/observability/declarations";
import type { CoreHttpHandler } from "./core-http-contract";
import { executeCoreHttp } from "~/core-http/internal/http";
import { observeWorkerRequest } from "~/runtime/telemetry/telemetry";

const coreHttpRuntime = ManagedRuntime.make(Layer.empty);

const rejectionBoundary = (request: Request): CoreRejectionBoundary => {
  const pathname = new URL(request.url).pathname;

  if (pathname === "/mcp") return "mcp";

  return pathname === "/providers/kapso/callback" || pathname === "/providers/wompi/billing-events"
    ? "providerCallback"
    : "http";
};

type CoreComposition = Readonly<{
  telemetry: TelemetryService;
  institutions: typeof registeredConnectionInstitutionIds;
}>;

export const coreHttpHandler = ({ telemetry, institutions }: CoreComposition): CoreHttpHandler => {
  const observeRejections = coreRejectionObserver();

  return (request, environment) =>
    Effect.gen(function* () {
      const clients = yield* Layer.build(OutboundHttpLive).pipe(
        Effect.provideService(FetchHttpClient.Fetch, globalThis.fetch)
      );

      const response = yield* executeCoreHttp({
        request,
        environment,
        telemetry,
      }).pipe(
        Effect.provideService(HttpClient.HttpClient, Context.get(clients, HttpClient.HttpClient))
      );

      yield* observeRejections({
        status: response.status,
        boundary: rejectionBoundary(request),
        now: yield* Clock.currentTimeMillis,
      });

      return response;
    }).pipe(
      Effect.provideService(ConnectionInstitutions, institutions),
      Effect.provideService(ConnectionSandboxAdmission, bancolombiaSandboxAdmission(environment)),
      Effect.scoped,
      (work) =>
        Effect.flatMap(Clock.currentTimeMillis, (receivedAtUnixMilliseconds) =>
          observeWorkerRequest(work, {
            environment,
            telemetry,
            operation: "worker.core.fetch",
            parent: Option.getOrUndefined(
              decodeTraceParent({
                value: Option.fromNullOr(request.headers.get(workerInternalTraceHeader)),
                receivedAtUnixMilliseconds,
              })
            ),
          })
        ),
      (program) => coreHttpRuntime.runPromise(program, { signal: request.signal })
    );
};
