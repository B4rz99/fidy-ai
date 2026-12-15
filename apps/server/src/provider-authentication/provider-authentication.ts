import { appProviderPaths, microsoftProviderPaths, providerPaths } from "./declarations";

export {
  ownsProviderLinkPath,
  linkLocalProvider,
} from "~/provider-authentication/internal/local-link";

export { providerConfiguration } from "~/provider-authentication/internal/configuration";

export {
  type ProviderCarrier,
  appReturnRedirect,
  callbackRedirect,
  cookieVerifier,
  redirectTo,
  validCode,
  rejectionReason as providerRejectionReason,
} from "~/provider-authentication/internal/callback";

export {
  appTicketResponse,
  authorizationUrl,
  prepareAttempt,
  startedResponse,
  verifierCookie,
} from "~/provider-authentication/internal/start";

export { validateGoogleToken } from "~/provider-authentication/internal/google-token";

export { validateMicrosoftToken } from "~/provider-authentication/internal/microsoft-token";

export const appProviderPathList: ReadonlyArray<string> = Object.values(appProviderPaths).flatMap(
  (paths) => Object.values(paths)
);

export const ownsProviderAuthenticationPath = (path: string): boolean =>
  [
    ...Object.values(providerPaths),
    ...Object.values(microsoftProviderPaths),
    ...appProviderPathList,
  ].some((owned) => owned === path);
