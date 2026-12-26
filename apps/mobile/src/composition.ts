import { Layer } from "effect";
import type { HttpClient } from "effect/http";
import type { Biometrics, OfferAnswer } from "@/features/app-lock/contract";
import { AppLockModel } from "@/features/app-lock/model";
import type { ExternalPage, RecoveryClipboard } from "@/features/authentication/contract";
import { AuthenticationModel } from "@/features/authentication/model";
import { DashboardModel } from "@/features/dashboard/model";
import { QuickRecordModel } from "@/features/quick-record/model";
import type { Navigator } from "@/navigation/navigator";
import { BearerCustody } from "@/session/custody";
import { type ApiOrigin, WebSessionOwner } from "@/session/owner";
import type { SecureStorage } from "@/session/secure-storage";
import { BearerTransport } from "@/transport/http";

export type AppCore =
  | AuthenticationModel
  | DashboardModel
  | QuickRecordModel
  | AppLockModel
  | WebSessionOwner
  | BearerTransport;

export const appCore: Layer.Layer<
  AppCore,
  never,
  | SecureStorage
  | Navigator
  | HttpClient.HttpClient
  | ApiOrigin
  | ExternalPage
  | RecoveryClipboard
  | Biometrics
  | OfferAnswer
> = Layer.merge(AuthenticationModel.layer, AppLockModel.layer).pipe(
  Layer.provideMerge(QuickRecordModel.layer),
  Layer.provideMerge(DashboardModel.layer),
  Layer.provideMerge(WebSessionOwner.layer),
  Layer.provideMerge(BearerTransport.layer),
  Layer.provide(BearerCustody.supplyingTransport)
);
