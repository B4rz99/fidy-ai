import { microsoftProviderPaths, providerPaths } from "./declarations";

export {
  ownsProviderLinkPath,
  linkLocalProvider,
} from "~/provider-authentication/internal/local-link";

export { providerConfiguration } from "~/provider-authentication/internal/configuration";

export {
  callbackRedirect,
  cookieVerifier,
  validCode,
  rejectionReason as providerRejectionReason,
} from "~/provider-authentication/internal/callback";

export { prepareAttempt, startedResponse } from "~/provider-authentication/internal/start";

export { validateGoogleToken } from "~/provider-authentication/internal/google-token";

export { validateMicrosoftToken } from "~/provider-authentication/internal/microsoft-token";

export const ownsProviderAuthenticationPath = (path: string): boolean =>
  [...Object.values(providerPaths), ...Object.values(microsoftProviderPaths)].some(
    (owned) => owned === path
  );
