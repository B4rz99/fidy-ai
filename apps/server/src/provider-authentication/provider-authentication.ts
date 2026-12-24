import {
  appProviderPaths,
  appleAppProviderPaths,
  appleProviderPaths,
  microsoftProviderPaths,
  providerPaths,
} from "./declarations";

export {
  ownsProviderLinkPath,
  linkLocalProvider,
} from "~/provider-authentication/internal/local-link";

export { providerConfiguration } from "~/provider-authentication/internal/configuration";

export {
  appReturnRedirect,
  callbackRedirect,
  cookieVerifier,
  formPostRedirect,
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

export { validateGoogleToken } from "~/provider-authentication/internal/google-token";

export { validateMicrosoftToken } from "~/provider-authentication/internal/microsoft-token";

export {
  validateAppleToken,
  verifyAppleIdentityToken,
} from "~/provider-authentication/internal/apple-token";

export type { Validation } from "~/provider-authentication/internal/token-contract";

export const appProviderPathList: ReadonlyArray<string> = Object.values(appProviderPaths).flatMap(
  (paths) => Object.values(paths)
);

export const ownsProviderAuthenticationPath = (path: string): boolean =>
  [
    ...Object.values(providerPaths),
    ...Object.values(microsoftProviderPaths),
    ...Object.values(appleProviderPaths),
    ...Object.values(appleAppProviderPaths),
    ...appProviderPathList,
  ].some((owned) => owned === path);
