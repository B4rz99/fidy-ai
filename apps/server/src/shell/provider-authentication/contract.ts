import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";
import { BrowserLoginPairingId, BrowserLoginPrivateVerifier } from "~/core/browser-login/contract";
import { BackupRecoveryCode } from "~/core/recovery/contract";
import { PolicyUrl } from "~/core/consent/contract";
import { OAuthConnected, OAuthReviewChoice } from "~/shell/oauth-agents/contract";

const maximumRevisionLength = 128;

export const providerLinkInvalidStatus = 400;

const unavailableStatus = 503;

export const providerLinkStaleStatus = 403;

export const providerLinkConflictStatus = 409;

export const providerPaths = {
  disclosure: "/web/providers/disclosure",
  start: "/web/providers/google/start",
  callback: "/providers/google/callback",
  status: "/web/providers/google/status",
  complete: "/web/providers/google/complete",
} as const;

export const microsoftProviderPaths = {
  start: "/web/providers/microsoft/start",
  callback: "/providers/microsoft/callback",
  status: "/web/providers/microsoft/status",
  complete: "/web/providers/microsoft/complete",
} as const;

export const providerLinkPaths = {
  google: "/web/providers/google/link",
  microsoft: "/web/providers/microsoft/link",
} as const;

export const AuthenticationProvider = Schema.Literals(["google", "microsoft"]);

export type AuthenticationProvider = typeof AuthenticationProvider.Type;

export const ProviderBrowserProof = Schema.Struct({
  pairingId: BrowserLoginPairingId,
  privateVerifier: BrowserLoginPrivateVerifier,
  review: Schema.optionalKey(OAuthReviewChoice),
});

export const fidyWhatsAppUrl = "https://wa.me/12056871742";

export const ProviderAuthenticationStatus = Schema.Struct({
  status: Schema.Literals(["pending", "verified", "rejected"]),
});

export const StartProviderAuthentication = Schema.Union([
  Schema.Struct({
    ...ProviderBrowserProof.fields,
    intent: Schema.Literal("signup"),
    consentRevision: Schema.String.check(Schema.isMaxLength(maximumRevisionLength)),
  }),
  Schema.Struct({
    ...ProviderBrowserProof.fields,
    intent: Schema.Literal("oauth"),
    consentRevision: Schema.String.check(Schema.isMaxLength(maximumRevisionLength)),
  }),
  Schema.Struct({
    ...ProviderBrowserProof.fields,
    intent: Schema.Literals(["login", "link"]),
  }),
]);

export const ProviderCompletion = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("created"),
    backupRecoveryCode: Schema.RedactedFromValue(BackupRecoveryCode),
  }),
  Schema.Struct({ status: Schema.Literal("approved") }),
  Schema.Struct({ status: Schema.Literal("connected"), ...OAuthConnected.fields }),
]);

export const ProviderLinked = Schema.Struct({
  status: Schema.Literal("linked"),
  backupRecoveryCode: Schema.RedactedFromValue(BackupRecoveryCode),
});

export const ProviderLinkConflict = Schema.Struct({ status: Schema.Literals(["owned", "linked"]) });

export const ProviderLinkStale = Schema.Struct({ status: Schema.Literal("stale") });

export const WebSignupDisclosure = Schema.Struct({
  revision: Schema.String,
  text: Schema.String,
  policy: Schema.Struct({ publicUrl: PolicyUrl }),
});

const Refusal = Schema.Struct({ status: Schema.Literals(["invalid", "unavailable"]) });

export const ProviderAuthenticationGroup = HttpApiGroup.make("providerAuthentication")
  .add(
    HttpApiEndpoint.get("disclosure", providerPaths.disclosure, {
      success: WebSignupDisclosure,
      error: HttpApiSchema.status(unavailableStatus)(Refusal),
    })
  )
  .add(
    HttpApiEndpoint.post("start", providerPaths.start, {
      payload: StartProviderAuthentication,
      success: Schema.Struct({ authorizationUrl: Schema.String }),
      error: [
        HttpApiSchema.status(providerLinkInvalidStatus)(Refusal),
        HttpApiSchema.status(unavailableStatus)(Refusal),
      ],
    })
  )
  .add(
    HttpApiEndpoint.post("status", providerPaths.status, {
      payload: ProviderBrowserProof,
      success: ProviderAuthenticationStatus,
      error: HttpApiSchema.status(providerLinkInvalidStatus)(Refusal),
    })
  )
  .add(
    HttpApiEndpoint.post("complete", providerPaths.complete, {
      payload: ProviderBrowserProof,
      success: ProviderCompletion,
      error: [
        HttpApiSchema.status(providerLinkInvalidStatus)(Refusal),
        HttpApiSchema.status(unavailableStatus)(Refusal),
      ],
    })
  )
  .add(
    HttpApiEndpoint.post("link", providerLinkPaths.google, {
      payload: ProviderBrowserProof,
      success: ProviderLinked,
      error: [
        HttpApiSchema.status(providerLinkInvalidStatus)(Refusal),
        HttpApiSchema.status(providerLinkStaleStatus)(ProviderLinkStale),
        HttpApiSchema.status(providerLinkConflictStatus)(ProviderLinkConflict),
        HttpApiSchema.status(unavailableStatus)(Refusal),
      ],
    })
  )
  .add(
    HttpApiEndpoint.post("linkMicrosoft", providerLinkPaths.microsoft, {
      payload: ProviderBrowserProof,
      success: ProviderLinked,
      error: [
        HttpApiSchema.status(providerLinkInvalidStatus)(Refusal),
        HttpApiSchema.status(providerLinkStaleStatus)(ProviderLinkStale),
        HttpApiSchema.status(providerLinkConflictStatus)(ProviderLinkConflict),
        HttpApiSchema.status(unavailableStatus)(Refusal),
      ],
    })
  )
  .add(
    HttpApiEndpoint.post("startMicrosoft", microsoftProviderPaths.start, {
      payload: StartProviderAuthentication,
      success: Schema.Struct({ authorizationUrl: Schema.String }),
      error: [
        HttpApiSchema.status(providerLinkInvalidStatus)(Refusal),
        HttpApiSchema.status(unavailableStatus)(Refusal),
      ],
    })
  )
  .add(
    HttpApiEndpoint.post("statusMicrosoft", microsoftProviderPaths.status, {
      payload: ProviderBrowserProof,
      success: ProviderAuthenticationStatus,
      error: HttpApiSchema.status(providerLinkInvalidStatus)(Refusal),
    })
  )
  .add(
    HttpApiEndpoint.post("completeMicrosoft", microsoftProviderPaths.complete, {
      payload: ProviderBrowserProof,
      success: ProviderCompletion,
      error: [
        HttpApiSchema.status(providerLinkInvalidStatus)(Refusal),
        HttpApiSchema.status(unavailableStatus)(Refusal),
      ],
    })
  );
