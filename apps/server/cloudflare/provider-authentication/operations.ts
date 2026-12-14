import {
  microsoftProviderPaths,
  providerPaths,
} from "../../src/shell/provider-authentication/contract";

export { ownsProviderLinkPath, linkLocalProvider } from "./internal/local-link";

export { providerConfiguration } from "./internal/configuration";

export {
  callbackRedirect,
  cookieVerifier,
  validCode,
  rejectionReason as providerRejectionReason,
} from "./internal/callback";

export { prepareAttempt, startedResponse } from "./internal/start";

export { validateGoogleToken } from "./internal/google-token";

export { validateMicrosoftToken } from "./internal/microsoft-token";

export const ownsProviderAuthenticationPath = (path: string): boolean =>
  [...Object.values(providerPaths), ...Object.values(microsoftProviderPaths)].some(
    (owned) => owned === path
  );
