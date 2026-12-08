import { Effect, Layer, Schema } from "effect";
import Constants from "expo-constants";
import { router } from "expo-router";
import { FetchHttpClient, type HttpClient } from "effect/http";
import { type AppCore, appCore } from "../composition";
import { Navigator } from "../navigation/navigator";
import { routeHref } from "../navigation/routes";
import { ApiOrigin } from "../session/owner";
import type { SecureStorage } from "../session/secure-storage";
import { developmentBridge } from "./development-bridge";
import { developmentHost } from "./development-host";
import { nativeSecureStorage } from "./secure-storage";

const AppExtra = Schema.Struct({ apiOrigin: Schema.String });

const developmentApiPort = 4176;

export type NativeApp = AppCore | Navigator | SecureStorage | HttpClient.HttpClient;

const apiOrigin = __DEV__
  ? `http://${developmentHost}:${developmentApiPort}`
  : Schema.decodeUnknownSync(AppExtra)(Constants.expoConfig?.extra).apiOrigin;

const httpClient: Layer.Layer<HttpClient.HttpClient> = FetchHttpClient.layer.pipe(
  Layer.provide(Layer.succeed(FetchHttpClient.Fetch, globalThis.fetch)),
  Layer.provide(
    Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual", credentials: "omit" })
  )
);

const routerNavigator = Navigator.layer((route) =>
  Effect.sync(() => router.navigate(routeHref(route)))
);

export const nativeApp: Layer.Layer<NativeApp> = Layer.effectDiscard(
  Effect.forkScoped(developmentBridge)
).pipe(
  Layer.provideMerge(appCore),
  Layer.provideMerge(routerNavigator),
  Layer.provideMerge(nativeSecureStorage),
  Layer.provideMerge(httpClient),
  Layer.provide(Layer.succeed(ApiOrigin, apiOrigin))
);
