import { BrowserSessionGroup } from "~/web-session/declarations";
import { ProcessingConsentGroup } from "~/processing-consent/declarations";
import { ProviderAuthenticationGroup } from "~/provider-authentication/declarations";
import { OAuthConnectionsGroup, OAuthReviewGroup } from "~/oauth-agents/declarations";
import { HttpApi, OpenApi } from "effect/http-api";
import { AppLoginGroup, BrowserLoginWebAuthGroup } from "~/browser-login/declarations";
import {
  BrowserPairingEmailAuthenticationWebAuthGroup,
  EmailAuthenticationGroup,
} from "~/email-authentication/declarations";
import { IdentityGroup } from "~/identity/declarations";
import { RecoveryGroup } from "~/recovery/declarations";
import { ConnectionBrowserApi } from "~/connections/declarations";
import { WhatsAppConnectionGroup } from "~/onboarding/declarations";

export {
  AppLoginApi,
  AuthenticatedAppPairing,
  browserLoginApprovalMessage,
  browserLoginApprovalUrl,
} from "~/browser-login/declarations";

export { fidyWhatsAppUrl } from "~/provider-authentication/declarations";

export type { AuthenticationProvider } from "~/provider-authentication/declarations";

export {
  BrowserLoginWebAuthGroup,
  BrowserLoginRateLimitedApi,
  BrowserLoginUnavailableApi,
  browserLoginUnavailableBody,
  BrowserLoginPairingInvalidApi,
  BrowserLoginPollingRateLimitedApi,
  browserLoginPairingInvalidBody,
  RedeemBrowserLoginPairingPayload,
  PendingBrowserLoginPairing,
  AuthenticatedBrowserLoginPairing,
} from "~/browser-login/declarations";

export {
  CompleteEmailReplacementPayload,
  CompletedEmailReplacement,
  EmailReplacementInvalidApi,
  EmailReplacementOriginRejectedApi,
  EmailReplacementPayloadTooLargeApi,
  EmailReplacementUnsupportedMediaTypeApi,
  EmailReplacementFreshPairingRequiredApi,
  emailReplacementInvalidBody,
  emailReplacementFreshBody,
  browserPairingEmailAuthenticationInvalidBody,
  StartBrowserPairingEmailAuthenticationPayload,
  CompleteBrowserPairingEmailAuthenticationPayload,
  PendingBrowserPairingEmailAuthentication,
  ApprovedBrowserPairingEmailAuthentication,
  BrowserPairingEmailAuthenticationInvalidApi,
  BrowserPairingEmailAuthenticationOriginRejectedApi,
  BrowserPairingEmailAuthenticationPayloadTooLargeApi,
  BrowserPairingEmailAuthenticationUnsupportedMediaTypeApi,
  BrowserPairingEmailAuthenticationUnavailableApi,
} from "~/email-authentication/declarations";

export { BrowserPairingEmailAuthenticationWebAuthGroup } from "~/email-authentication/declarations";

export class WebAuthApi extends HttpApi.make("webAuth")
  .add(BrowserLoginWebAuthGroup)
  .add(BrowserSessionGroup)
  .add(ProcessingConsentGroup)
  .add(ProviderAuthenticationGroup)
  .add(WhatsAppConnectionGroup)
  .add(OAuthReviewGroup)
  .add(OAuthConnectionsGroup)
  .addHttpApi(ConnectionBrowserApi)
  .add(BrowserPairingEmailAuthenticationWebAuthGroup)
  .annotate(OpenApi.Title, "fidy-ai WebAuth API") {}

export type WebAuthApiGroups =
  typeof WebAuthApi extends HttpApi.HttpApi<infer _Identifier, infer Groups> ? Groups : never;

export const webAuthenticationEndpoints = {
  startPairing: BrowserLoginWebAuthGroup.endpoints.startPairing,
  redeemPairing: BrowserLoginWebAuthGroup.endpoints.redeemPairing,
  logout: BrowserLoginWebAuthGroup.endpoints.logout,
  logoutEverywhere: BrowserLoginWebAuthGroup.endpoints.logoutEverywhere,
  startEmail: BrowserPairingEmailAuthenticationWebAuthGroup.endpoints.start,
  completeEmail: BrowserPairingEmailAuthenticationWebAuthGroup.endpoints.complete,
  requestReplacement: EmailAuthenticationGroup.endpoints.requestEmailReplacement,
  completeReplacement: EmailAuthenticationGroup.endpoints.completeEmailReplacement,
  rotateRecovery: RecoveryGroup.endpoints.rotateBackupRecoveryCode,
  currentUser: IdentityGroup.endpoints.getCurrentUser,
  startAppPairing: AppLoginGroup.endpoints.startPairing,
  redeemAppPairing: AppLoginGroup.endpoints.redeemPairing,
  appLogout: AppLoginGroup.endpoints.logout,
} as const;
