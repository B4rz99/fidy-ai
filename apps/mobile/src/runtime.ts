import { ownNativeFetch } from "@fidy/server/native-http";
import { Layer } from "effect";
import type { HttpClient } from "effect/http";
import { type AppCore, appCore } from "./composition";
import { AppleSignIns } from "@/commands/apple-sign-in.fixture";
import { Sensor } from "@/commands/biometrics.fixture";
import { LoginApproval } from "@/commands/login-approval.fixture";
import { ProviderSheets } from "@/commands/provider-sheet.fixture";
import { type Biometrics, OfferAnswer } from "@/features/app-lock/contract";
import { ExternalPage, RecoveryClipboard } from "@/features/authentication/contract";
import { Navigator } from "@/navigation/navigator";
import { ApiOrigin } from "@/session/owner";
import { SecureStorage } from "@/session/secure-storage";
import { fetchHttpClient } from "@/transport/http";

export const nativeHttpClient: Layer.Layer<HttpClient.HttpClient> = fetchHttpClient(
  ownNativeFetch(globalThis.fetch)
);

export type HeadlessConfig = Readonly<{ apiOrigin: string; fixtureOrigin: string }>;

export type Phone = SecureStorage | Sensor | Biometrics | OfferAnswer;

export const newPhone: Layer.Layer<Phone> = Layer.mergeAll(
  SecureStorage.memory,
  Sensor.fixture,
  OfferAnswer.memory
);

export type HeadlessApp =
  | AppCore
  | LoginApproval
  | ProviderSheets
  | AppleSignIns
  | Phone
  | ExternalPage
  | RecoveryClipboard
  | Navigator
  | HttpClient.HttpClient;

export const headlessAppOn = ({
  apiOrigin,
  fixtureOrigin,
  phone,
}: HeadlessConfig & Readonly<{ phone: Layer.Layer<Phone> }>): Layer.Layer<HeadlessApp> =>
  appCore.pipe(
    Layer.provideMerge(Navigator.memory),
    Layer.provideMerge(LoginApproval.layer(fixtureOrigin)),
    Layer.provideMerge(ProviderSheets.fixture),
    Layer.provideMerge(AppleSignIns.layer(fixtureOrigin)),
    Layer.provideMerge(ExternalPage.memory),
    Layer.provideMerge(RecoveryClipboard.memory),
    Layer.provideMerge(phone),
    Layer.provideMerge(nativeHttpClient),
    Layer.provide(Layer.succeed(ApiOrigin, apiOrigin))
  );

export const headlessApp = (config: HeadlessConfig): Layer.Layer<HeadlessApp> =>
  headlessAppOn({ ...config, phone: newPhone });
