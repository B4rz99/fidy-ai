import { ownNativeFetch } from "@fidy/server/native-http";
import { Layer } from "effect";
import { FetchHttpClient, type HttpClient } from "effect/http";
import { type AppCore, appCore } from "./composition";
import { LoginApproval } from "./commands/login-approval";
import { Navigator } from "./navigation/navigator";
import { ApiOrigin } from "./session/owner";
import { SecureStorage } from "./session/secure-storage";

export const nativeHttpClient: Layer.Layer<HttpClient.HttpClient> = FetchHttpClient.layer.pipe(
  Layer.provide(Layer.succeed(FetchHttpClient.Fetch, ownNativeFetch(globalThis.fetch))),
  Layer.provide(
    Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual", credentials: "omit" })
  )
);

export type HeadlessConfig = Readonly<{ apiOrigin: string; fixtureOrigin: string }>;

export type HeadlessApp =
  | AppCore
  | LoginApproval
  | Navigator
  | SecureStorage
  | HttpClient.HttpClient;

export const headlessApp = ({
  apiOrigin,
  fixtureOrigin,
}: HeadlessConfig): Layer.Layer<HeadlessApp> =>
  appCore.pipe(
    Layer.provideMerge(Navigator.memory),
    Layer.provideMerge(LoginApproval.layer(fixtureOrigin)),
    Layer.provideMerge(SecureStorage.memory),
    Layer.provideMerge(nativeHttpClient),
    Layer.provide(Layer.succeed(ApiOrigin, apiOrigin))
  );
