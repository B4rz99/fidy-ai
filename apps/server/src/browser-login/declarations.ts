import { logoutEverywhereEndpoint, logoutWebSessionEndpoint } from "~/web-session/declarations";
import {
  BrowserLoginPairingId,
  StartedBrowserLoginPairing,
  browserLoginPollingIntervalSeconds,
} from "./model.pure";
import { type Brand, Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api";
import { WebSessionBearer } from "~/web-session/model.pure";
import { CanonicalOperationId } from "~/canonical-operations/model.pure";
import { UtcTimestamp } from "~/kernel/time.pure";
import {
  AppProviderAuthenticationGroup,
  fidyWhatsAppUrl,
} from "~/provider-authentication/declarations";

import {
  type CanonicalRejectedFailure,
  NextOperations,
  OperationResponse,
  omittedTag,
} from "~/public-http/declarations";
import { operationPolicy, verifiedWhatsAppHostedOnly } from "~/canonical-policy/declarations";

export const browserLoginApprovalOperation = CanonicalOperationId.make(
  "browserLogin.approvePairing"
);

export const browserLoginApprovalGenericMessage =
  "This pairing is no longer valid. Start again." as const;

export const browserLoginApprovalMessage = (publicCode: string): string =>
  `Aprueba el código de inicio de sesión ${publicCode}`;

export const browserLoginApprovalUrl = (publicCode: string): string =>
  `${fidyWhatsAppUrl}?text=${encodeURIComponent(browserLoginApprovalMessage(publicCode))}`;

export class BrowserLoginPairingApprovalRejected
  extends Schema.Error<
    BrowserLoginPairingApprovalRejected,
    Brand.Brand<"BrowserLoginPairingApprovalRejected">
  >("BrowserLoginPairingApprovalRejected")(
    {
      ...omittedTag("BrowserLoginPairingApprovalRejected"),
      error: Schema.Struct({
        code: Schema.Literal("validation_failed"),
        message: Schema.Literal(browserLoginApprovalGenericMessage),
      }),
      next: NextOperations,
    },
    { httpApiStatus: 400 }
  )
  implements CanonicalRejectedFailure
{
  readonly canonicalOutcome = "rejected" as const;
}

export class BrowserLoginPairingApprovalRateLimited
  extends Schema.Error<
    BrowserLoginPairingApprovalRateLimited,
    Brand.Brand<"BrowserLoginPairingApprovalRateLimited">
  >("BrowserLoginPairingApprovalRateLimited")(
    {
      ...omittedTag("BrowserLoginPairingApprovalRateLimited"),
      error: Schema.Struct({
        code: Schema.Literal("rate_limited"),
        message: Schema.Literal(browserLoginApprovalGenericMessage),
        retryAfterSeconds: Schema.Int.check(Schema.isGreaterThan(0)),
      }),
      next: NextOperations,
    },
    { httpApiStatus: 429 }
  )
  implements CanonicalRejectedFailure
{
  readonly canonicalOutcome = "rejected" as const;
}

export const ApproveBrowserLoginPairingPayload = Schema.Struct({
  publicCode: Schema.String,
}).annotate({ identifier: "ApproveBrowserLoginPairingPayload" });

export const BrowserLoginPairingApproval = Schema.Struct({
  pairingId: BrowserLoginPairingId,
  expiresAt: UtcTimestamp,
}).annotate({ identifier: "BrowserLoginPairingApproval" });

export const BrowserLoginGroup = HttpApiGroup.make("browserLogin").add(
  HttpApiEndpoint.post("approvePairing", "/browser-login/pairings/approve", {
    payload: ApproveBrowserLoginPairingPayload,
    success: OperationResponse(BrowserLoginPairingApproval),
    error: [BrowserLoginPairingApprovalRejected, BrowserLoginPairingApprovalRateLimited],
  })
    .annotate(
      OpenApi.Description,
      "Approve the displayed browser pairing code for this User. The host requires exact explicit " +
        "confirmation before execution; the code is public and is never a browser credential."
    )
    .annotateMerge(
      operationPolicy({
        access: verifiedWhatsAppHostedOnly,
        requiredTier: "free",
        agentConfirmation: "required",
        kind: "mutation",
      })
    )
);

const browserLoginUnavailableError = {
  code: "rate_limited",
  message: "El inicio de sesión no está disponible temporalmente. Intenta de nuevo más tarde.",
} as const;

const BrowserLoginUnavailableError = Schema.Struct({
  code: Schema.Literal(browserLoginUnavailableError.code),
  message: Schema.Literal(browserLoginUnavailableError.message),
});

export class BrowserLoginRateLimitedApi extends Schema.Error<
  BrowserLoginRateLimitedApi,
  Brand.Brand<"BrowserLoginRateLimitedApi">
>("BrowserLoginRateLimitedApi")({ error: BrowserLoginUnavailableError }, { httpApiStatus: 429 }) {}

export class BrowserLoginUnavailableApi extends Schema.Error<
  BrowserLoginUnavailableApi,
  Brand.Brand<"BrowserLoginUnavailableApi">
>("BrowserLoginUnavailableApi")({ error: BrowserLoginUnavailableError }, { httpApiStatus: 503 }) {}

export const browserLoginUnavailableBody = Schema.encodeSync(
  Schema.toCodecJson(BrowserLoginUnavailableApi)
)(BrowserLoginUnavailableApi.make({ error: browserLoginUnavailableError }));

const browserLoginPairingInvalidError = {
  code: "pairing_invalid",
  message: "Esta vinculación ya no es válida. Inicia de nuevo.",
} as const;

const BrowserLoginPairingInvalidError = Schema.Struct({
  code: Schema.Literal(browserLoginPairingInvalidError.code),
  message: Schema.Literal(browserLoginPairingInvalidError.message),
});

export class BrowserLoginPairingInvalidApi extends Schema.Error<
  BrowserLoginPairingInvalidApi,
  Brand.Brand<"BrowserLoginPairingInvalidApi">
>("BrowserLoginPairingInvalidApi")(
  { error: BrowserLoginPairingInvalidError },
  { httpApiStatus: 400 }
) {}

export class BrowserLoginPollingRateLimitedApi extends Schema.Error<
  BrowserLoginPollingRateLimitedApi,
  Brand.Brand<"BrowserLoginPollingRateLimitedApi">
>("BrowserLoginPollingRateLimitedApi")(
  {
    error: Schema.Struct({
      code: Schema.Literal("rate_limited"),
      retryAfterSeconds: Schema.Int.check(Schema.isGreaterThan(0)),
    }),
  },
  { httpApiStatus: 429 }
) {}

export const browserLoginPairingInvalidBody = {
  error: browserLoginPairingInvalidError,
} as const;

export const RedeemBrowserLoginPairingPayload = Schema.Struct({
  pairingId: Schema.optional(Schema.Unknown),
  privateVerifier: Schema.optional(Schema.Unknown),
});

export type RedeemBrowserLoginPairingPayload = typeof RedeemBrowserLoginPairingPayload.Type;

export const PendingBrowserLoginPairing = Schema.Struct({
  status: Schema.Literal("pending_approval"),
  expiresAt: UtcTimestamp,
  pollingIntervalSeconds: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(browserLoginPollingIntervalSeconds)
  ),
}).annotate({ identifier: "PendingBrowserLoginPairing", httpApiStatus: 202 });

export type PendingBrowserLoginPairing = typeof PendingBrowserLoginPairing.Type;

export const AuthenticatedBrowserLoginPairing = Schema.Struct({
  status: Schema.Literal("authenticated"),
}).annotate({ identifier: "AuthenticatedBrowserLoginPairing", httpApiStatus: 200 });

export type AuthenticatedBrowserLoginPairing = typeof AuthenticatedBrowserLoginPairing.Type;

export const browserLoginPaths = {
  start: "/web/pairings",
  redeem: "/web/pairings/redeem",
} as const;

export const BrowserLoginWebAuthGroup = HttpApiGroup.make("browserLogin")
  .add(
    HttpApiEndpoint.post("startPairing", browserLoginPaths.start, {
      success: StartedBrowserLoginPairing,
      error: [BrowserLoginRateLimitedApi, BrowserLoginUnavailableApi],
    }).annotate(
      OpenApi.Description,
      "Create one short-lived browser login pairing and return its private verifier once."
    )
  )
  .add(
    HttpApiEndpoint.post("redeemPairing", browserLoginPaths.redeem, {
      payload: RedeemBrowserLoginPairingPayload,
      success: [PendingBrowserLoginPairing, AuthenticatedBrowserLoginPairing],
      error: [
        BrowserLoginPairingInvalidApi,
        BrowserLoginPollingRateLimitedApi,
        BrowserLoginUnavailableApi,
      ],
    }).annotate(
      OpenApi.Description,
      "Poll one browser pairing and atomically redeem it after hosted approval."
    )
  )
  .add(logoutWebSessionEndpoint)
  .add(logoutEverywhereEndpoint);

export const appLoginPaths = {
  start: "/app/pairings",
  redeem: "/app/pairings/redeem",
  logout: "/app/session/logout",
} as const;

export const loginPairingPaths: ReadonlyArray<string> = [
  browserLoginPaths.start,
  browserLoginPaths.redeem,
  appLoginPaths.start,
  appLoginPaths.redeem,
];

export const AuthenticatedAppPairing = Schema.Struct({
  status: Schema.Literal("authenticated"),
  session: Schema.RedactedFromValue(WebSessionBearer),
}).annotate({ identifier: "AuthenticatedAppPairing", httpApiStatus: 200 });

export type AuthenticatedAppPairing = typeof AuthenticatedAppPairing.Type;

export const AppLoginGroup = HttpApiGroup.make("appLogin")
  .add(
    HttpApiEndpoint.post("startPairing", appLoginPaths.start, {
      success: StartedBrowserLoginPairing,
      error: [BrowserLoginRateLimitedApi, BrowserLoginUnavailableApi],
    }).annotate(
      OpenApi.Description,
      "Create one short-lived Fidy app login pairing and return its private verifier once."
    )
  )
  .add(
    HttpApiEndpoint.post("redeemPairing", appLoginPaths.redeem, {
      payload: RedeemBrowserLoginPairingPayload,
      success: [PendingBrowserLoginPairing, AuthenticatedAppPairing],
      error: [
        BrowserLoginPairingInvalidApi,
        BrowserLoginPollingRateLimitedApi,
        BrowserLoginUnavailableApi,
      ],
    }).annotate(
      OpenApi.Description,
      "Poll one Fidy app pairing and atomically redeem it after approval, disclosing the WebSession bearer once."
    )
  )
  .add(
    HttpApiEndpoint.post("logout", appLoginPaths.logout, {
      success: HttpApiSchema.NoContent,
    }).annotate(OpenApi.Description, "Revoke the Fidy app's current WebSession.")
  );

export class AppLoginApi extends HttpApi.make("appLogin")
  .add(AppLoginGroup)
  .add(AppProviderAuthenticationGroup)
  .annotate(OpenApi.Title, "fidy-ai AppLogin API") {}
