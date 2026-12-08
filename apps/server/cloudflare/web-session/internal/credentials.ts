import { Option, Schema } from "effect";
import { WebSessionBearer } from "../../../src/core/web-session/contract";
import type { WebSessionCarrier } from "../../../src/shell/canonical-policy/contract";
import { appCarrierHeader } from "../contract";

const cookieName = "__Host-fidy_session=";

export const sessionCookie = (request: Request): Option.Option<WebSessionBearer> => {
  const cookies =
    request.headers
      .get("cookie")
      ?.split(";")
      .map((value) => value.trim()) ?? [];

  const selected = cookies.filter((cookie) => cookie.startsWith(cookieName));

  if (selected.length !== 1) return Option.none();

  return Schema.decodeUnknownOption(WebSessionBearer)(selected[0]?.slice(cookieName.length));
};

const bearerPrefix = "Bearer ";

export const hasBrowserCarrier = (request: Request): boolean =>
  request.headers.has("cookie") || request.headers.has("origin");

export const sessionCarrier = (request: Request): WebSessionCarrier =>
  request.headers.get(appCarrierHeader) === "app" ? "app" : "browser";

export const sessionBearer = (request: Request): Option.Option<WebSessionBearer> => {
  const authorization = request.headers.get("authorization");

  if (hasBrowserCarrier(request) || authorization?.startsWith(bearerPrefix) !== true) {
    return Option.none();
  }

  return Schema.decodeOption(WebSessionBearer)(authorization.slice(bearerPrefix.length));
};

export const sessionDigest = (value: WebSessionBearer): Promise<Uint8Array> =>
  crypto.subtle
    .digest("SHA-256", new TextEncoder().encode(value))
    .then((digest) => new Uint8Array(digest));

export const sessionCookieHeader = (token: WebSessionBearer): string => cookieName + token;

export const sessionSetCookie = (token: string): string =>
  `__Host-fidy_session=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=7776000`;
