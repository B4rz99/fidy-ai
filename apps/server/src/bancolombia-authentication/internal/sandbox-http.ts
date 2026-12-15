import { Effect } from "effect";
import { HttpClient } from "effect/http";
import type { BancolombiaSandboxHttpService } from "~/outbound-http/declarations";
import { BancolombiaSandboxHttp } from "~/outbound-http/operations";

export const sandboxHttp = (
  httpClient: HttpClient.HttpClient
): Effect.Effect<BancolombiaSandboxHttpService> =>
  BancolombiaSandboxHttp.make.pipe(Effect.provideService(HttpClient.HttpClient, httpClient));
