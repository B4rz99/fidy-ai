import { Effect, Layer, Schema } from "effect";
import Constants from "expo-constants";
import { router } from "expo-router";
import type { HttpClient } from "effect/http";
import { type AppCore, appCore } from "@/composition";
import { nativeBiometrics } from "@/features/app-lock/biometrics.adapter";
import type { Biometrics, OfferAnswer } from "@/features/app-lock/contract";
import { nativeOfferAnswer } from "@/features/app-lock/offer-answer.adapter";
import { nativePresence } from "@/features/app-lock/presence.adapter";
import type {
  AppleSignIn,
  ExternalPage,
  ProviderSheet,
  RecoveryClipboard,
} from "@/features/authentication/contract";
import {
  nativeExternalPage,
  nativeRecoveryClipboard,
} from "@/features/authentication/external.adapter";
import { nativeAppleSignIn } from "@/features/authentication/apple-sign-in.adapter";
import { nativeProviderSheet } from "@/features/authentication/provider-sheet.adapter";
import type { WhatsApp } from "@/features/authentication/whatsapp";
import { nativeWhatsApp } from "@/features/authentication/whatsapp.adapter";
import { Navigator } from "@/navigation/navigator";
import { routeHref } from "@/navigation/routes";
import { ApiOrigin } from "@/session/owner";
import type { SecureStorage } from "@/session/secure-storage";
import { nativeSecureStorage } from "@/session/secure-storage.adapter";
import { fetchHttpClient } from "@/transport/http";
import { developmentBridge } from "./development-bridge";
import { developmentHost } from "./development-host";

const AppExtra = Schema.Struct({ apiOrigin: Schema.String });

const developmentApiPort = 4176;

export type NativeApp =
  | AppCore
  | Navigator
  | ProviderSheet
  | AppleSignIn
  | WhatsApp
  | ExternalPage
  | RecoveryClipboard
  | Biometrics
  | OfferAnswer
  | SecureStorage
  | HttpClient.HttpClient;

const apiOrigin = __DEV__
  ? `http://${developmentHost}:${developmentApiPort}`
  : Schema.decodeUnknownSync(AppExtra)(Constants.expoConfig?.extra).apiOrigin;

const httpClient: Layer.Layer<HttpClient.HttpClient> = fetchHttpClient(globalThis.fetch);

const routerNavigator = Navigator.layer((route) =>
  Effect.sync(() => router.navigate(routeHref(route)))
);

export const nativeApp: Layer.Layer<NativeApp> = developmentBridge.pipe(
  Effect.forkScoped,
  Layer.effectDiscard,
  Layer.merge(nativePresence),
  Layer.provideMerge(appCore),
  Layer.provideMerge(nativeAppleSignIn),
  Layer.provideMerge(nativeProviderSheet),
  Layer.provideMerge(nativeWhatsApp),
  Layer.provideMerge(nativeExternalPage),
  Layer.provideMerge(nativeRecoveryClipboard),
  Layer.provideMerge(nativeBiometrics),
  Layer.provideMerge(nativeOfferAnswer),
  Layer.provideMerge(routerNavigator),
  Layer.provideMerge(nativeSecureStorage),
  Layer.provideMerge(httpClient),
  Layer.provide(Layer.succeed(ApiOrigin, apiOrigin))
);
