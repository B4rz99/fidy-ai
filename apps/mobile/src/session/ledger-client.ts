import { FidyApi, TokenAuthorizationClientAnonymousLive } from "@fidy/server/client";
import { Effect, Layer, type Scope } from "effect";
import { HttpApiClient } from "effect/http-api";
import { type BearerMissing, BearerTransport } from "@/transport/http";
import { ApiOrigin } from "./owner";

export type LedgerClient = Pick<
  HttpApiClient.ForApi<typeof FidyApi, BearerMissing>,
  "transactions" | "categories"
>;

export const makeLedgerClient: Effect.Effect<
  LedgerClient,
  never,
  BearerTransport | ApiOrigin | Scope.Scope
> = Effect.gen(function* () {
  const transport = yield* BearerTransport;
  const authorization = yield* Layer.build(TokenAuthorizationClientAnonymousLive);
  const baseUrl = yield* ApiOrigin;
  const options = { httpClient: transport.client, baseUrl } as const;

  return yield* Effect.all({
    transactions: HttpApiClient.group(FidyApi, { ...options, group: "transactions" }),
    categories: HttpApiClient.group(FidyApi, { ...options, group: "categories" }),
  }).pipe(Effect.provideContext(authorization));
});
