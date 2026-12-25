import { Effect, Layer, Option } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { SecureStorage } from "@/session/secure-storage";
import { type HeadlessApp, type Phone, headlessAppOn, newPhone } from "@/runtime";
import type { LocalServer } from "./local-server";

export const localApp = Effect.fn(function* (
  server: Pick<LocalServer, "api" | "fixtures">,
  kept: Layer.Layer<SecureStorage> | Layer.Layer<Phone> = SecureStorage.memory
) {
  const services = yield* Layer.build(
    headlessAppOn({
      apiOrigin: server.api,
      fixtureOrigin: server.fixtures,
      phone: Layer.merge(newPhone, kept),
    })
  );

  return <A, E>(effect: Effect.Effect<A, E, HeadlessApp>): Effect.Effect<A, E> =>
    Effect.provideContext(effect, services);
});

export const userStatus = Effect.fn(function* (server: Pick<LocalServer, "api">, bearer: string) {
  const client = yield* HttpClient.HttpClient;

  const response = yield* client.execute(
    HttpClientRequest.get(new URL("/user", server.api)).pipe(HttpClientRequest.bearerToken(bearer))
  );

  return response.status;
});

export const endOnServer = Effect.fn(function* (server: Pick<LocalServer, "api">, bearer: string) {
  const client = yield* HttpClient.HttpClient;

  yield* client
    .execute(
      HttpClientRequest.post(new URL("/app/session/logout", server.api)).pipe(
        HttpClientRequest.bearerToken(bearer)
      )
    )
    .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));
});

export const storedBearer = SecureStorage.pipe(
  Effect.service,
  Effect.flatMap((storage) => storage.read),
  Effect.map(Option.map(({ bearer }) => bearer))
);
