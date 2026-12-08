import { BrowserSessionGroup } from "~/shell/web-session/contract";
import { ProcessingConsentGroup } from "~/shell/processing-consent/contract";
import { ProviderAuthenticationGroup } from "~/shell/provider-authentication/contract";
import { OAuthConnectionsGroup, OAuthReviewGroup } from "~/shell/oauth-agents/contract";
import { HttpApi, OpenApi } from "effect/http-api";
import { AppLoginGroup, BrowserLoginWebAuthGroup } from "~/shell/browser-login/contract";
import {
  BrowserPairingEmailAuthenticationWebAuthGroup,
  EmailAuthenticationGroup,
} from "~/shell/email-authentication/contract";
import { IdentityGroup } from "~/shell/identity/contract";
import { RecoveryGroup } from "~/shell/recovery/contract";
import { ConnectionBrowserApi } from "~/shell/connections/contract";
import { WhatsAppConnectionGroup } from "~/shell/onboarding/contract";

export { AppLoginApi, AuthenticatedAppPairing } from "~/shell/browser-login/contract";

export { fidyWhatsAppUrl } from "~/shell/provider-authentication/contract";

export type { AuthenticationProvider } from "~/shell/provider-authentication/contract";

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
} from "~/shell/browser-login/contract";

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
} from "~/shell/email-authentication/contract";

export { BrowserPairingEmailAuthenticationWebAuthGroup } from "~/shell/email-authentication/contract";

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
