import { ownNativeFetch } from "@fidy/server/native-http";
import { Layer } from "effect";
import { FetchHttpClient, type HttpClient } from "effect/http";
import { ApiOrigin, WebSessionOwner } from "./session/owner";
import { PairingApproval } from "./session/pairing-approval";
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
  | PairingApproval
  | SecureStorage
  | HttpClient.HttpClient;

export const headlessApp = ({
  apiOrigin,
  fixtureOrigin,
}: HeadlessConfig): Layer.Layer<HeadlessApp> =>
  WebSessionOwner.layer.pipe(
    Layer.provideMerge(BearerTransport.layer),
    Layer.provideMerge(PairingApproval.fixture(fixtureOrigin)),
    Layer.provideMerge(SecureStorage.memory),
    Layer.provideMerge(nativeHttpClient),
    Layer.provide(Layer.succeed(ApiOrigin, apiOrigin))
  );
