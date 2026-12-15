import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api";
import { BrowserLoginPairingId, BrowserLoginPrivateVerifier } from "~/browser-login/model.pure";
import { BackupRecoveryCode } from "~/recovery/model.pure";
import { PolicyUrl } from "~/consent/model.pure";

const maximumRevisionLength = 128;

export const providerLinkInvalidStatus = 400;

const unavailableStatus = 503;

export const providerLinkStaleStatus = 403;

export const providerLinkConflictStatus = 409;

export const AuthenticationProvider = Schema.Literals(["google", "microsoft"]);

export type AuthenticationProvider = typeof AuthenticationProvider.Type;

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

type AppProviderPaths = Readonly<{
  start: `/app/providers/${AuthenticationProvider}/start`;
  authorize: `/app/providers/${AuthenticationProvider}/authorize`;
  status: `/app/providers/${AuthenticationProvider}/status`;
  complete: `/app/providers/${AuthenticationProvider}/complete`;
}>;

export const appProviderPaths: Readonly<Record<AuthenticationProvider, AppProviderPaths>> = {
  google: {
    start: "/app/providers/google/start",
    authorize: "/app/providers/google/authorize",
    status: "/app/providers/google/status",
    complete: "/app/providers/google/complete",
  },
  microsoft: {
    start: "/app/providers/microsoft/start",
    authorize: "/app/providers/microsoft/authorize",
    status: "/app/providers/microsoft/status",
    complete: "/app/providers/microsoft/complete",
  },
};

export const appProviderReturn = "fidy://auth/return";

export const appProviderTicketParameter = "ticket";

export const appProviderReturnParameter = "proof";

export const ProviderBrowserProof = Schema.Struct({
  pairingId: BrowserLoginPairingId,
  privateVerifier: BrowserLoginPrivateVerifier,
});

export const fidyWhatsAppUrl = "https://wa.me/12056871742";

export const ProviderAuthenticationStatus = Schema.Struct({
  status: Schema.Literals(["pending", "verified", "rejected"]),
});

const StartProviderSignup = Schema.Struct({
  ...ProviderBrowserProof.fields,
  intent: Schema.Literal("signup"),
  consentRevision: Schema.String.check(Schema.isMaxLength(maximumRevisionLength)),
});

export const StartProviderAuthentication = Schema.Union([
  StartProviderSignup,
  Schema.Struct({
    ...ProviderBrowserProof.fields,
    intent: Schema.Literals(["login", "link"]),
  }),
]);

export const StartAppProviderAuthentication = Schema.Union([
  StartProviderSignup,
  Schema.Struct({ ...ProviderBrowserProof.fields, intent: Schema.Literal("login") }),
]);

export type StartAppProviderAuthentication = typeof StartAppProviderAuthentication.Type;

export const AppProviderTicket = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u))
  .pipe(Schema.brand("AppProviderTicket"))
  .annotate({ identifier: "AppProviderTicket" });

export const AppProviderReturnProof = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u))
  .pipe(Schema.brand("AppProviderReturnProof"))
  .annotate({ identifier: "AppProviderReturnProof" });

export const CompleteAppProviderAuthentication = Schema.Struct({
  ...ProviderBrowserProof.fields,
  returnProof: AppProviderReturnProof,
});

export const StartedAppProviderAuthentication = Schema.Struct({
  ticket: Schema.RedactedFromValue(AppProviderTicket),
}).annotate({ identifier: "StartedAppProviderAuthentication" });

export const ProviderCompletion = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("created"),
    backupRecoveryCode: Schema.RedactedFromValue(BackupRecoveryCode),
  }),
  Schema.Struct({ status: Schema.Literal("approved") }),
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

export const ProviderRefusal = Schema.Struct({
  status: Schema.Literals(["invalid", "unavailable"]),
});

export const ProviderAuthenticationGroup = HttpApiGroup.make("providerAuthentication")
  .add(
    HttpApiEndpoint.get("disclosure", providerPaths.disclosure, {
      success: WebSignupDisclosure,
      error: HttpApiSchema.status(unavailableStatus)(ProviderRefusal),
    })
  )
  .add(
    HttpApiEndpoint.post("start", providerPaths.start, {
      payload: StartProviderAuthentication,
      success: Schema.Struct({ authorizationUrl: Schema.String }),
      error: [
        HttpApiSchema.status(providerLinkInvalidStatus)(ProviderRefusal),
        HttpApiSchema.status(unavailableStatus)(ProviderRefusal),
      ],
    })
  )
  .add(
    HttpApiEndpoint.post("status", providerPaths.status, {
      payload: ProviderBrowserProof,
      success: ProviderAuthenticationStatus,
      error: HttpApiSchema.status(providerLinkInvalidStatus)(ProviderRefusal),
    })
  )
  .add(
    HttpApiEndpoint.post("complete", providerPaths.complete, {
      payload: ProviderBrowserProof,
      success: ProviderCompletion,
      error: [
        HttpApiSchema.status(providerLinkInvalidStatus)(ProviderRefusal),
        HttpApiSchema.status(unavailableStatus)(ProviderRefusal),
      ],
    })
  )
  .add(
    HttpApiEndpoint.post("link", providerLinkPaths.google, {
      payload: ProviderBrowserProof,
      success: ProviderLinked,
      error: [
        HttpApiSchema.status(providerLinkInvalidStatus)(ProviderRefusal),
        HttpApiSchema.status(providerLinkStaleStatus)(ProviderLinkStale),
        HttpApiSchema.status(providerLinkConflictStatus)(ProviderLinkConflict),
        HttpApiSchema.status(unavailableStatus)(ProviderRefusal),
      ],
    })
  )
  .add(
    HttpApiEndpoint.post("linkMicrosoft", providerLinkPaths.microsoft, {
      payload: ProviderBrowserProof,
      success: ProviderLinked,
      error: [
        HttpApiSchema.status(providerLinkInvalidStatus)(ProviderRefusal),
        HttpApiSchema.status(providerLinkStaleStatus)(ProviderLinkStale),
        HttpApiSchema.status(providerLinkConflictStatus)(ProviderLinkConflict),
        HttpApiSchema.status(unavailableStatus)(ProviderRefusal),
      ],
    })
  )
  .add(
    HttpApiEndpoint.post("startMicrosoft", microsoftProviderPaths.start, {
      payload: StartProviderAuthentication,
      success: Schema.Struct({ authorizationUrl: Schema.String }),
      error: [
        HttpApiSchema.status(providerLinkInvalidStatus)(ProviderRefusal),
        HttpApiSchema.status(unavailableStatus)(ProviderRefusal),
      ],
    })
  )
  .add(
    HttpApiEndpoint.post("statusMicrosoft", microsoftProviderPaths.status, {
      payload: ProviderBrowserProof,
      success: ProviderAuthenticationStatus,
      error: HttpApiSchema.status(providerLinkInvalidStatus)(ProviderRefusal),
    })
  )
  .add(
    HttpApiEndpoint.post("completeMicrosoft", microsoftProviderPaths.complete, {
      payload: ProviderBrowserProof,
      success: ProviderCompletion,
      error: [
        HttpApiSchema.status(providerLinkInvalidStatus)(ProviderRefusal),
        HttpApiSchema.status(unavailableStatus)(ProviderRefusal),
      ],
    })
  );

const AppProviderParams = Schema.Struct({ provider: AuthenticationProvider });

export const AppProviderAuthenticationGroup = HttpApiGroup.make("appProviderAuthentication")
  .add(
    HttpApiEndpoint.get("disclosure", providerPaths.disclosure, {
      success: WebSignupDisclosure,
      error: HttpApiSchema.status(unavailableStatus)(ProviderRefusal),
    })
  )
  .add(
    HttpApiEndpoint.post("start", "/app/providers/:provider/start", {
      params: AppProviderParams,
      payload: StartAppProviderAuthentication,
      success: StartedAppProviderAuthentication,
      error: [
        HttpApiSchema.status(providerLinkInvalidStatus)(ProviderRefusal),
        HttpApiSchema.status(unavailableStatus)(ProviderRefusal),
      ],
    }).annotate(
      OpenApi.Description,
      "Start provider authentication for a Fidy app pairing and return the one-use ticket the system authentication session opens."
    )
  )
  .add(
    HttpApiEndpoint.post("status", "/app/providers/:provider/status", {
      params: AppProviderParams,
      payload: ProviderBrowserProof,
      success: ProviderAuthenticationStatus,
      error: HttpApiSchema.status(providerLinkInvalidStatus)(ProviderRefusal),
    })
  )
  .add(
    HttpApiEndpoint.post("complete", "/app/providers/:provider/complete", {
      params: AppProviderParams,
      payload: CompleteAppProviderAuthentication,
      success: ProviderCompletion,
      error: [
        HttpApiSchema.status(providerLinkInvalidStatus)(ProviderRefusal),
        HttpApiSchema.status(unavailableStatus)(ProviderRefusal),
      ],
    })
  );
