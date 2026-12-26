import { Effect, Layer, Option, Stream } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { Atom, AtomRegistry } from "effect/reactivity";
import type { AppState } from "@/commands/catalog";
import { feedAtom } from "@/features/dashboard/model";
import { quickRecordAtom } from "@/features/quick-record/state";
import { WebSessionOwner, sessionAtom } from "@/session/owner";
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

export type Observed = Pick<AppState, "session" | "quickRecord" | "feed">;

const observedAtom = Atom.make((get): Observed => ({
  session: get(sessionAtom),
  quickRecord: get(quickRecordAtom),
  feed: get(feedAtom),
}));

export const observedOnce = (
  reached: (state: Observed) => boolean
): Effect.Effect<Observed, never, WebSessionOwner> =>
  WebSessionOwner.pipe(
    Effect.service,
    Effect.flatMap((owner) =>
      owner.registries.pipe(
        Stream.switchMap((registry) => AtomRegistry.toStream(registry, observedAtom)),
        Stream.filter(reached),
        Stream.runHead
      )
    ),
    Effect.map(Option.getOrThrow)
  );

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
