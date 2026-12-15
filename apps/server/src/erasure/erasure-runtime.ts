import { accessSigningKeysOutboundHttp } from "~/shell/outbound-http/operations";
import type { ErasureRegistry } from "./erasure-contract";
import { nativeOperatorRequest } from "~/erasure/internal/operator-request";
import { Effect, Layer, ManagedRuntime } from "effect";

import { registryRequest } from "~/erasure/internal/registry-transport";

export { registryStorage as makeSqliteErasureRegistry } from "~/erasure/internal/registry-storage";

export { registryClient as makeRemoteErasureRegistry } from "~/erasure/internal/registry-transport";

const registryRuntime = ManagedRuntime.make(Layer.empty);

export const handleErasureRegistry = (
  input: Readonly<{ request: Request; registry: ErasureRegistry }>
): Promise<Response> => registryRuntime.runPromise(registryRequest(input));

export const handleNativeErasureOperator = Effect.fn(function* (
  request: Request,
  environment: Parameters<typeof nativeOperatorRequest>[0]["environment"]
) {
  const http = yield* accessSigningKeysOutboundHttp(environment.CLOUDFLARE_ACCESS_ISSUER);

  return yield* nativeOperatorRequest({ request, environment, http });
});
