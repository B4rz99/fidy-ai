import { Effect, Layer, Option } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { SecureStorage } from "@/session/secure-storage";
import { type HeadlessApp, headlessAppStoringIn } from "@/runtime";
import type { LocalServer } from "./local-server";

export const localApp = Effect.fn(function* (
  server: Pick<LocalServer, "api" | "fixtures">,
  storage: Layer.Layer<SecureStorage> = SecureStorage.memory
) {
  const services = yield* Layer.build(
    headlessAppStoringIn({ apiOrigin: server.api, fixtureOrigin: server.fixtures, storage })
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

export const storedBearer = SecureStorage.pipe(
  Effect.service,
  Effect.flatMap((storage) => storage.read),
  Effect.map(Option.map(({ bearer }) => bearer))
);
