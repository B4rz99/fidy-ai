import type { OwnedStatement } from "~/shell/owner-write/contract";
import { type Brand, Data, type Effect, Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import { BrowserLoginPairingInvalidApi } from "~/shell/browser-login/contract";
import { BrowserLoginPairingId, BrowserLoginPrivateVerifier } from "~/core/browser-login/contract";

import {
  EmailAddress,
  type EmailProofPurpose,
  EmailVerificationCode,
  browserPairingEmailRetryAfterSeconds,
} from "~/core/email-authentication/contract";
import type { UserId } from "~/core/identity/contract";
import {
  AtomicBatchEligible,
  browserOperationPolicy,
  freshWebSessionOnly,
} from "~/shell/canonical-policy/contract";
import { OperationResponse } from "~/shell/public-http/contract";

export const emailReplacementPath = "/email/replacement";

export const emailReplacementCompletionPath = "/web/email/replacement/verify";

export const RequestEmailReplacementPayload = Schema.Struct({
  candidateEmail: EmailAddress,
}).annotate({ identifier: "RequestEmailReplacementPayload" });

export const EmailReplacementPending = Schema.Struct({
  status: Schema.Literal("pending"),
}).annotate({ identifier: "EmailReplacementPending" });

const emailReplacementInvalidError = {
  code: "verification_invalid",
  message: "El código no es válido. Revisa el correo o solicita uno nuevo.",
} as const;

const emailReplacementFreshError = {
  code: "fresh_pairing_required",
  message: "Vincula el navegador de nuevo antes de cambiar tu correo.",
} as const;

const emailReplacementUnavailableError = {
  code: "replacement_unavailable",
  message: "No pudimos confirmar el cambio de correo. Comprueba tu correo al iniciar sesión.",
} as const;

export const CompleteEmailReplacementPayload = Schema.Struct({
  candidateEmail: EmailAddress,
  combinedCode: EmailVerificationCode,
});

export type CompleteEmailReplacementPayload = typeof CompleteEmailReplacementPayload.Type;

export const CompletedEmailReplacement = Schema.Struct({
  status: Schema.Literal("replaced"),
}).annotate({ identifier: "CompletedEmailReplacement" });

const emailReplacementInvalidFields = {
  error: Schema.Struct({
    code: Schema.Literal(emailReplacementInvalidError.code),
    message: Schema.Literal(emailReplacementInvalidError.message),
  }),
};

export class EmailReplacementInvalidApi extends Schema.Error<
  EmailReplacementInvalidApi,
  Brand.Brand<"EmailReplacementInvalidApi">
>("EmailReplacementInvalidApi")(emailReplacementInvalidFields, { httpApiStatus: 400 }) {}

export class EmailReplacementOriginRejectedApi extends Schema.Error<
  EmailReplacementOriginRejectedApi,
  Brand.Brand<"EmailReplacementOriginRejectedApi">
>("EmailReplacementOriginRejectedApi")(emailReplacementInvalidFields, { httpApiStatus: 403 }) {}

export class EmailReplacementPayloadTooLargeApi extends Schema.Error<
  EmailReplacementPayloadTooLargeApi,
  Brand.Brand<"EmailReplacementPayloadTooLargeApi">
>("EmailReplacementPayloadTooLargeApi")(emailReplacementInvalidFields, { httpApiStatus: 413 }) {}

export class EmailReplacementUnsupportedMediaTypeApi extends Schema.Error<
  EmailReplacementUnsupportedMediaTypeApi,
  Brand.Brand<"EmailReplacementUnsupportedMediaTypeApi">
>("EmailReplacementUnsupportedMediaTypeApi")(emailReplacementInvalidFields, {
  httpApiStatus: 415,
}) {}

export class EmailReplacementFreshPairingRequiredApi extends Schema.Error<
  EmailReplacementFreshPairingRequiredApi,
  Brand.Brand<"EmailReplacementFreshPairingRequiredApi">
>("EmailReplacementFreshPairingRequiredApi")(
  {
    error: Schema.Struct({
      code: Schema.Literal(emailReplacementFreshError.code),
      message: Schema.Literal(emailReplacementFreshError.message),
    }),
  },
  { httpApiStatus: 401 }
) {}

export class EmailReplacementUnavailableApi extends Schema.Error<
  EmailReplacementUnavailableApi,
  Brand.Brand<"EmailReplacementUnavailableApi">
>("EmailReplacementUnavailableApi")(
  {
    error: Schema.Struct({
      code: Schema.Literal(emailReplacementUnavailableError.code),
      message: Schema.Literal(emailReplacementUnavailableError.message),
    }),
  },
  { httpApiStatus: 503 }
) {}

export const emailReplacementInvalidBody = { error: emailReplacementInvalidError } as const;

export const emailReplacementFreshBody = { error: emailReplacementFreshError } as const;

export const emailReplacementUnavailableBody = { error: emailReplacementUnavailableError } as const;

const browserPairingEmailAuthenticationInvalidError = {
  code: "authentication_invalid",
  message: "El código no es válido. Inicia de nuevo o solicita otro correo.",
} as const;

const BrowserPairingEmailAuthenticationInvalidFields = {
  error: Schema.Struct({
    code: Schema.Literal(browserPairingEmailAuthenticationInvalidError.code),
    message: Schema.Literal(browserPairingEmailAuthenticationInvalidError.message),
  }),
};

export const browserPairingEmailAuthenticationInvalidBody = {
  error: browserPairingEmailAuthenticationInvalidError,
} as const;

export const StartBrowserPairingEmailAuthenticationPayload = Schema.Struct({
  pairingId: BrowserLoginPairingId,
  privateVerifier: BrowserLoginPrivateVerifier,
  email: EmailAddress,
});

export type StartBrowserPairingEmailAuthenticationPayload =
  typeof StartBrowserPairingEmailAuthenticationPayload.Type;

export const CompleteBrowserPairingEmailAuthenticationPayload = Schema.Struct({
  pairingId: BrowserLoginPairingId,
  privateVerifier: BrowserLoginPrivateVerifier,
  combinedCode: EmailVerificationCode,
});

export type CompleteBrowserPairingEmailAuthenticationPayload =
  typeof CompleteBrowserPairingEmailAuthenticationPayload.Type;

export const PendingBrowserPairingEmailAuthentication = Schema.Struct({
  status: Schema.Literal("pending"),
  retryAfterSeconds: Schema.Literal(browserPairingEmailRetryAfterSeconds),
}).annotate({ identifier: "PendingBrowserPairingEmailAuthentication", httpApiStatus: 202 });

export const ApprovedBrowserPairingEmailAuthentication = Schema.Struct({
  status: Schema.Literal("pairing_approved"),
}).annotate({ identifier: "ApprovedBrowserPairingEmailAuthentication" });

export class BrowserPairingEmailAuthenticationInvalidApi extends Schema.Error<
  BrowserPairingEmailAuthenticationInvalidApi,
  Brand.Brand<"BrowserPairingEmailAuthenticationInvalidApi">
>("BrowserPairingEmailAuthenticationInvalidApi")(BrowserPairingEmailAuthenticationInvalidFields, {
  httpApiStatus: 400,
}) {}

export class BrowserPairingEmailAuthenticationOriginRejectedApi extends Schema.Error<
  BrowserPairingEmailAuthenticationOriginRejectedApi,
  Brand.Brand<"BrowserPairingEmailAuthenticationOriginRejectedApi">
>("BrowserPairingEmailAuthenticationOriginRejectedApi")(
  BrowserPairingEmailAuthenticationInvalidFields,
  { httpApiStatus: 403 }
) {}

export class BrowserPairingEmailAuthenticationPayloadTooLargeApi extends Schema.Error<
  BrowserPairingEmailAuthenticationPayloadTooLargeApi,
  Brand.Brand<"BrowserPairingEmailAuthenticationPayloadTooLargeApi">
>("BrowserPairingEmailAuthenticationPayloadTooLargeApi")(
  BrowserPairingEmailAuthenticationInvalidFields,
  { httpApiStatus: 413 }
) {}

export class BrowserPairingEmailAuthenticationUnsupportedMediaTypeApi extends Schema.Error<
  BrowserPairingEmailAuthenticationUnsupportedMediaTypeApi,
  Brand.Brand<"BrowserPairingEmailAuthenticationUnsupportedMediaTypeApi">
>("BrowserPairingEmailAuthenticationUnsupportedMediaTypeApi")(
  BrowserPairingEmailAuthenticationInvalidFields,
  { httpApiStatus: 415 }
) {}

export class BrowserPairingEmailAuthenticationUnavailableApi extends Schema.Error<
  BrowserPairingEmailAuthenticationUnavailableApi,
  Brand.Brand<"BrowserPairingEmailAuthenticationUnavailableApi">
>("BrowserPairingEmailAuthenticationUnavailableApi")(
  BrowserPairingEmailAuthenticationInvalidFields,
  { httpApiStatus: 503 }
) {}

const requestEmailReplacement = HttpApiEndpoint.post(
  "requestEmailReplacement",
  emailReplacementPath,
  {
    payload: RequestEmailReplacementPayload,
    success: OperationResponse(EmailReplacementPending),
  }
)
  .annotate(
    OpenApi.Description,
    "Request verification of a replacement mailbox after User confirmation. Pending may mean existing work was preserved; it does not prove admission or delivery."
  )
  .annotate(AtomicBatchEligible, false)
  .annotateMerge(
    browserOperationPolicy({
      access: freshWebSessionOnly,
      requiredTier: "free",
      agentConfirmation: "not-required",
      kind: "mutation",
    })
  );

const completeEmailReplacement = HttpApiEndpoint.post(
  "completeEmailReplacement",
  emailReplacementCompletionPath,
  {
    payload: CompleteEmailReplacementPayload,
    success: OperationResponse(CompletedEmailReplacement),
    error: [
      EmailReplacementInvalidApi,
      EmailReplacementUnavailableApi,
      EmailReplacementFreshPairingRequiredApi,
      EmailReplacementOriginRejectedApi,
      EmailReplacementPayloadTooLargeApi,
      EmailReplacementUnsupportedMediaTypeApi,
    ],
  }
)
  .annotate(
    OpenApi.Description,
    "Verify the candidate mailbox and replace the one VerifiedEmailCredential under a fresh WebSession."
  )
  .annotate(AtomicBatchEligible, false)
  .annotateMerge(
    browserOperationPolicy({
      access: freshWebSessionOnly,
      requiredTier: "free",
      agentConfirmation: "not-required",
      kind: "mutation",
    })
  );

export const EmailAuthenticationGroup = HttpApiGroup.make("emailAuthentication")
  .add(requestEmailReplacement)
  .add(completeEmailReplacement);

export class EmailSendFailed extends Data.TaggedError("EmailSendFailed")<{
  readonly certainty: "rejected" | "ambiguous";
  readonly retryable: boolean;
}> {}

export type EmailDeliveryPortService = {
  readonly send: (input: {
    readonly purpose: EmailProofPurpose;
    readonly to: EmailAddress;
    readonly combinedCode: EmailVerificationCode;
    readonly idempotencyKey: string;
  }) => Effect.Effect<void, EmailSendFailed>;
};

export type EmailReplacementMutationService = Readonly<{
  request: (subject: UserId, candidate: EmailAddress) => Effect.Effect<void>;
  complete: (
    subject: UserId,
    proof: CompleteEmailReplacementPayload
  ) => Effect.Effect<
    boolean,
    EmailReplacementUnavailableApi | EmailReplacementFreshPairingRequiredApi
  >;
}>;

export type EmailPairingSubject = Readonly<{ subject: OwnedStatement }>;

export const BrowserPairingEmailAuthenticationWebAuthGroup = HttpApiGroup.make(
  "browserPairingEmailAuthentication"
)
  .add(
    HttpApiEndpoint.post("start", "/web/email/authentication/start", {
      payload: StartBrowserPairingEmailAuthenticationPayload,
      success: PendingBrowserPairingEmailAuthentication,
      error: [
        BrowserLoginPairingInvalidApi,
        BrowserPairingEmailAuthenticationInvalidApi,
        BrowserPairingEmailAuthenticationOriginRejectedApi,
        BrowserPairingEmailAuthenticationPayloadTooLargeApi,
        BrowserPairingEmailAuthenticationUnsupportedMediaTypeApi,
        BrowserPairingEmailAuthenticationUnavailableApi,
      ],
    })
  )
  .add(
    HttpApiEndpoint.post("complete", "/web/email/authentication/complete", {
      payload: CompleteBrowserPairingEmailAuthenticationPayload,
      success: ApprovedBrowserPairingEmailAuthentication,
      error: [
        BrowserPairingEmailAuthenticationInvalidApi,
        BrowserPairingEmailAuthenticationOriginRejectedApi,
        BrowserPairingEmailAuthenticationPayloadTooLargeApi,
        BrowserPairingEmailAuthenticationUnsupportedMediaTypeApi,
        BrowserPairingEmailAuthenticationUnavailableApi,
      ],
    })
  );
