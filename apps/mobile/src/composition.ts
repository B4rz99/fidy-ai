import { Layer } from "effect";
import type { HttpClient } from "effect/http";
import { DashboardModel } from "./features/dashboard/model";
import type { Navigator } from "./navigation/navigator";
import { type ApiOrigin, WebSessionOwner } from "./session/owner";
import { SecureStorage } from "./session/secure-storage";
import { BearerTransport } from "./transport/http";

export type AppCore = DashboardModel | WebSessionOwner | BearerTransport;

export const appCore: Layer.Layer<
  AppCore,
  never,
  SecureStorage | Navigator | HttpClient.HttpClient | ApiOrigin
> = DashboardModel.layer.pipe(
  Layer.provideMerge(WebSessionOwner.layer),
  Layer.provideMerge(BearerTransport.layer),
  Layer.provide(SecureStorage.bearerSource)
);
