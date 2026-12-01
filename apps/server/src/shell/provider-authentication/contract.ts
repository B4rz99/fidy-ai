import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";
import { BrowserLoginPairingId, BrowserLoginPrivateVerifier } from "~/core/browser-login/contract";
import { BackupRecoveryCode } from "~/core/recovery/contract";
import { PolicyUrl } from "~/core/consent/contract";

const maximumRevisionLength = 128;

const invalidStatus = 400;

const unavailableStatus = 503;

const staleStatus = 403;

const conflictStatus = 409;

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

export type AuthenticationProvider = "google" | "microsoft";

export const ProviderBrowserProof = Schema.Struct({
  pairingId: BrowserLoginPairingId,
  privateVerifier: BrowserLoginPrivateVerifier,
});

export const ProviderHandoffReference = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u)
);

export const ProviderHandoffSearch = Schema.Struct({
  handoff: Schema.optionalKey(ProviderHandoffReference),
});

export const fidyWhatsAppUrl = "https://wa.me/12056871742";

export const ProviderAssociationReview = Schema.Struct({
  confirmationText: Schema.String,
  status: Schema.Literal("awaiting_association"),
  associationCode: ProviderHandoffReference,
  accountLabel: Schema.String,
  whatsappPhone: Schema.NullOr(Schema.String),
});

export const ProviderCompletionProof = Schema.Struct({
  ...ProviderBrowserProof.fields,
  associationCode: Schema.optionalKey(ProviderHandoffReference),
});

export const ProviderAuthenticationStatus = Schema.Union([
  ProviderAssociationReview,
  Schema.Struct({ status: Schema.Literals(["pending", "verified", "rejected"]) }),
  Schema.Struct({
    status: Schema.Literal("awaiting_confirmation"),
    associationCode: ProviderHandoffReference,
  }),
]);

export const StartProviderAuthentication = Schema.Struct({
  ...ProviderBrowserProof.fields,
  intent: Schema.Literals(["signup", "login", "link"]),
  consentRevision: Schema.String.check(Schema.isMaxLength(maximumRevisionLength)),
  handoffReference: Schema.optionalKey(ProviderHandoffReference),
});

export const ProviderCompletion = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("created"),
    backupRecoveryCode: Schema.RedactedFromValue(BackupRecoveryCode),
    whatsappReturnUrl: Schema.optionalKey(Schema.Literal(fidyWhatsAppUrl)),
  }),
  Schema.Struct({
    status: Schema.Literal("approved"),
    whatsappReturnUrl: Schema.optionalKey(Schema.Literal(fidyWhatsAppUrl)),
  }),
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
        HttpApiSchema.status(invalidStatus)(Refusal),
        HttpApiSchema.status(unavailableStatus)(Refusal),
      ],
    })
  )
  .add(
    HttpApiEndpoint.post("status", providerPaths.status, {
      payload: ProviderBrowserProof,
      success: ProviderAuthenticationStatus,
      error: HttpApiSchema.status(invalidStatus)(Refusal),
    })
  )
  .add(
    HttpApiEndpoint.post("complete", providerPaths.complete, {
      payload: ProviderCompletionProof,
      success: ProviderCompletion,
      error: [
        HttpApiSchema.status(invalidStatus)(Refusal),
        HttpApiSchema.status(unavailableStatus)(Refusal),
      ],
    })
  )
  .add(
    HttpApiEndpoint.post("link", providerLinkPaths.google, {
      payload: ProviderBrowserProof,
      success: ProviderLinked,
      error: [
        HttpApiSchema.status(invalidStatus)(Refusal),
        HttpApiSchema.status(staleStatus)(ProviderLinkStale),
        HttpApiSchema.status(conflictStatus)(ProviderLinkConflict),
        HttpApiSchema.status(unavailableStatus)(Refusal),
      ],
    })
  )
  .add(
    HttpApiEndpoint.post("linkMicrosoft", providerLinkPaths.microsoft, {
      payload: ProviderBrowserProof,
      success: ProviderLinked,
      error: [
        HttpApiSchema.status(invalidStatus)(Refusal),
        HttpApiSchema.status(staleStatus)(ProviderLinkStale),
        HttpApiSchema.status(conflictStatus)(ProviderLinkConflict),
        HttpApiSchema.status(unavailableStatus)(Refusal),
      ],
    })
  )
  .add(
    HttpApiEndpoint.post("startMicrosoft", microsoftProviderPaths.start, {
      payload: StartProviderAuthentication,
      success: Schema.Struct({ authorizationUrl: Schema.String }),
      error: [
        HttpApiSchema.status(invalidStatus)(Refusal),
        HttpApiSchema.status(unavailableStatus)(Refusal),
      ],
    })
  )
  .add(
    HttpApiEndpoint.post("statusMicrosoft", microsoftProviderPaths.status, {
      payload: ProviderBrowserProof,
      success: ProviderAuthenticationStatus,
      error: HttpApiSchema.status(invalidStatus)(Refusal),
    })
  )
  .add(
    HttpApiEndpoint.post("completeMicrosoft", microsoftProviderPaths.complete, {
      payload: ProviderCompletionProof,
      success: ProviderCompletion,
      error: [
        HttpApiSchema.status(invalidStatus)(Refusal),
        HttpApiSchema.status(unavailableStatus)(Refusal),
      ],
    })
  );
