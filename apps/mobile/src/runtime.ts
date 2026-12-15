import { ownNativeFetch } from "@fidy/server/native-http";
import { Layer } from "effect";
import type { HttpClient } from "effect/http";
import { type AppCore, appCore } from "./composition";
import { LoginApproval } from "@/commands/login-approval.fixture";
import { ProviderSheets } from "@/commands/provider-sheet.fixture";
import { ExternalPage, RecoveryClipboard } from "@/features/authentication/contract";
import { Navigator } from "@/navigation/navigator";
import { ApiOrigin } from "@/session/owner";
import { SecureStorage } from "@/session/secure-storage";
import { fetchHttpClient } from "@/transport/http";

export const nativeHttpClient: Layer.Layer<HttpClient.HttpClient> = fetchHttpClient(
  ownNativeFetch(globalThis.fetch)
);

export type HeadlessConfig = Readonly<{ apiOrigin: string; fixtureOrigin: string }>;

export type HeadlessApp =
  | AppCore
  | LoginApproval
  | ProviderSheets
  | ExternalPage
  | RecoveryClipboard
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
    Layer.provideMerge(ProviderSheets.fixture),
    Layer.provideMerge(ExternalPage.memory),
    Layer.provideMerge(RecoveryClipboard.memory),
    Layer.provideMerge(SecureStorage.memory),
    Layer.provideMerge(nativeHttpClient),
    Layer.provide(Layer.succeed(ApiOrigin, apiOrigin))
  );
