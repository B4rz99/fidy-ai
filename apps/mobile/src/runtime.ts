import { ownNativeFetch } from "@fidy/server/native-http";
import { Layer } from "effect";
import { FetchHttpClient, type HttpClient } from "effect/http";
import { FixtureApproval } from "./driver/fixture-approval";
import { ApiOrigin, WebSessionOwner } from "./session/owner";
import { SecureStorage } from "./session/secure-storage";
import { BearerTransport } from "./transport/http";

export const nativeHttpClient: Layer.Layer<HttpClient.HttpClient> = FetchHttpClient.layer.pipe(
  Layer.provide(Layer.succeed(FetchHttpClient.Fetch, ownNativeFetch(globalThis.fetch))),
  Layer.provide(
    Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual", credentials: "omit" })
  )
);

export type HeadlessConfig = Readonly<{ apiOrigin: string; fixtureOrigin: string }>;

export type HeadlessApp =
  | WebSessionOwner
  | BearerTransport
  | FixtureApproval
  | SecureStorage
  | HttpClient.HttpClient;

export const headlessApp = ({
  apiOrigin,
  fixtureOrigin,
}: HeadlessConfig): Layer.Layer<HeadlessApp> =>
  WebSessionOwner.layer.pipe(
    Layer.provideMerge(BearerTransport.layer),
    Layer.provideMerge(SecureStorage.bearerSource),
    Layer.provideMerge(FixtureApproval.layer(fixtureOrigin)),
    Layer.provideMerge(SecureStorage.memory),
    Layer.provideMerge(nativeHttpClient),
    Layer.provide(Layer.succeed(ApiOrigin, apiOrigin))
  );
