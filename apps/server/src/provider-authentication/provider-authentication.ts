import { appProviderPaths, appleAppProviderPaths, webProviderPaths } from "./declarations";

export {
  ownsProviderLinkPath,
  linkLocalProvider,
} from "~/provider-authentication/internal/local-link";

export { providerConfiguration } from "~/provider-authentication/internal/configuration";

export {
  appReturnRedirect,
  callbackRedirect,
  cookieVerifier,
  appleFormRedirect,
  validCode,
  rejectionReason as providerRejectionReason,
} from "~/provider-authentication/internal/callback";

export {
  appTicketResponse,
  authorizationUrl,
  prepareAttempt,
  redirectTo,
  startedResponse,
  verifierCookie,
} from "~/provider-authentication/internal/start";

export { validateProviderToken } from "~/provider-authentication/internal/provider-token";

export { verifyAppleIdentityToken } from "~/provider-authentication/internal/apple-token";

export const appProviderPathList: ReadonlyArray<string> = Object.values(appProviderPaths).flatMap(
  (paths) => Object.values(paths)
);

export const ownsProviderAuthenticationPath = (path: string): boolean =>
  [
    ...Object.values(webProviderPaths).flatMap((paths) => Object.values(paths)),
    ...Object.values(appleAppProviderPaths),
    ...appProviderPathList,
  ].some((owned) => owned === path);
