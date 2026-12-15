import {
  appProviderPaths,
  microsoftProviderPaths,
  providerPaths,
} from "../../src/shell/provider-authentication/contract";

export { ownsProviderLinkPath, linkLocalProvider } from "./internal/local-link";

export { providerConfiguration } from "./internal/configuration";

export {
  type ProviderCarrier,
  callbackRedirect,
  cookieVerifier,
  redirectTo,
  validCode,
  rejectionReason as providerRejectionReason,
} from "./internal/callback";

export {
  appTicketResponse,
  authorizationUrl,
  prepareAttempt,
  startedResponse,
  verifierCookie,
} from "./internal/start";

export { validateGoogleToken } from "./internal/google-token";

export { validateMicrosoftToken } from "./internal/microsoft-token";

export const appProviderPathList: ReadonlyArray<string> = Object.values(appProviderPaths).flatMap(
  (paths) => Object.values(paths)
);

export const ownsProviderAuthenticationPath = (path: string): boolean =>
  [
    ...Object.values(providerPaths),
    ...Object.values(microsoftProviderPaths),
    ...appProviderPathList,
  ].some((owned) => owned === path);
