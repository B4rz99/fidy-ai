import { Option, Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api";
import { OnboardingStep } from "~/core/onboarding/contract";
import { OperationResponse } from "~/shell/public-http/contract";
import { operationPolicy, userOwnedAgentScoped } from "~/shell/canonical-policy/contract";

const invalidStatus = 400;

const staleStatus = 403;

const refusedStatus = 409;

const unavailableStatus = 503;

const connectCommandPrefix = "Conectar WhatsApp ";

export const whatsappConnectionPaths = {
  issue: "/web/whatsapp/connection",
  standing: "/web/whatsapp/connection/standing",
  decision: "/web/whatsapp/connection/decision",
} as const;

export const WhatsAppConnectCode = Schema.String.check(Schema.isPattern(/^[A-Z2-7]{26}$/u)).pipe(
  Schema.brand("WhatsAppConnectCode")
);

export type WhatsAppConnectCode = typeof WhatsAppConnectCode.Type;

export const connectCommand = (code: WhatsAppConnectCode): string => connectCommandPrefix + code;

export const findConnectCode = (text: string): Option.Option<WhatsAppConnectCode> => {
  const trimmed = text.trim();

  return trimmed.startsWith(connectCommandPrefix)
    ? Schema.decodeOption(WhatsAppConnectCode)(trimmed.slice(connectCommandPrefix.length))
    : Option.none();
};

export const PhoneSuffix = Schema.String.check(Schema.isPattern(/^[0-9]{4}$/u)).pipe(
  Schema.brand("PhoneSuffix")
);

export const WhatsAppConnectionIssued = Schema.Struct({
  code: Schema.RedactedFromValue(WhatsAppConnectCode),
  expiresAt: Schema.Int,
});

export const WhatsAppConnectionSetback = Schema.Literals([
  "declined",
  "already_connected",
  "phone_missing",
]);

export type WhatsAppConnectionSetback = typeof WhatsAppConnectionSetback.Type;

export const WhatsAppStanding = Schema.Union([
  Schema.Struct({ status: Schema.Literals(["connected", "missing"]) }),
  Schema.Struct({ status: Schema.Literal("confirming"), phoneSuffix: PhoneSuffix }),
]);

export type WhatsAppStanding = typeof WhatsAppStanding.Type;

export const WhatsAppConnectionStanding = Schema.Union([
  Schema.Struct({ status: Schema.Literal("waiting"), expiresAt: Schema.Int }),
  Schema.Struct({ status: Schema.Literal("confirming"), phoneSuffix: PhoneSuffix }),
  Schema.Struct({
    status: Schema.Literals(["connected", "expired", ...WhatsAppConnectionSetback.literals]),
  }),
]);

export type WhatsAppConnectionStanding = typeof WhatsAppConnectionStanding.Type;

export const WhatsAppConnectionDecision = Schema.Struct({
  decision: Schema.Literals(["confirm", "reject", "withdraw"]),
});

export const WhatsAppConnectionDecided = Schema.Struct({
  status: Schema.Literals(["connected", "cancelled", "withdrawn"]),
});

export const WhatsAppConnectionInvalid = Schema.Struct({ status: Schema.Literal("invalid") });

export const WhatsAppConnectionRefused = Schema.Struct({
  status: Schema.Literals(["connected", "expired"]),
});

export const WhatsAppConnectionStale = Schema.Struct({ status: Schema.Literal("stale") });

export const WhatsAppConnectionUnavailable = Schema.Struct({
  status: Schema.Literal("unavailable"),
});

const unavailable = HttpApiSchema.status(unavailableStatus)(WhatsAppConnectionUnavailable);

export const WhatsAppConnectionGroup = HttpApiGroup.make("whatsappConnection")
  .add(
    HttpApiEndpoint.post("issue", whatsappConnectionPaths.issue, {
      success: WhatsAppConnectionIssued,
      error: [
        HttpApiSchema.status(staleStatus)(WhatsAppConnectionStale),
        HttpApiSchema.status(refusedStatus)(WhatsAppConnectionRefused),
        unavailable,
      ],
    }).annotate(
      OpenApi.Description,
      "Issue a 10-minute one-time code that connects the WhatsApp caller who sends it to this web-created User."
    )
  )
  .add(
    HttpApiEndpoint.post("standing", whatsappConnectionPaths.standing, {
      success: WhatsAppConnectionStanding,
      error: unavailable,
    }).annotate(
      OpenApi.Description,
      "Read whether this session's WhatsApp connection waits for the code, waits for confirmation of the masked number, is connected, expired, or was declined or refused on the WhatsApp side."
    )
  )
  .add(
    HttpApiEndpoint.post("decide", whatsappConnectionPaths.decision, {
      payload: WhatsAppConnectionDecision,
      success: WhatsAppConnectionDecided,
      error: [
        HttpApiSchema.status(invalidStatus)(WhatsAppConnectionInvalid),
        HttpApiSchema.status(refusedStatus)(WhatsAppConnectionRefused),
        unavailable,
      ],
    }).annotate(
      OpenApi.Description,
      "Confirm or reject the WhatsApp caller that accepted the WhatsApp Consent with this session's code, or withdraw a code nobody has accepted yet."
    )
  );

export const OnboardingQuery = Schema.Struct({
  emailCapture: Schema.optionalKey(Schema.Literal("declined")),
}).annotate({ identifier: "OnboardingQuery" });

export const OnboardingState = Schema.Struct({
  step: OnboardingStep,
}).annotate({ identifier: "OnboardingState" });

const onboardingRead = operationPolicy({
  access: userOwnedAgentScoped("read"),
  requiredTier: "free",
  agentConfirmation: "not-required",
  kind: "query",
});

export const OnboardingGroup = HttpApiGroup.make("onboarding").add(
  HttpApiEndpoint.get("getOnboarding", "/onboarding", {
    query: OnboardingQuery,
    success: OperationResponse(OnboardingState),
  })
    .annotate(
      OpenApi.Description,
      "Read the User's current onboarding step and what to suggest next. Right after signup the step is first-expense: invite the User to record a first expense in their own words, such as \"almuerzo 25 mil\", and record it. After Activation the step is email-capture: offer automatic capture of the expenses arriving in the User's email, asking before changing any mail setting. When the User agrees, set up forwarding with the setup query and prove the path with a Manual forward of the latest bank email, then tell the User email capture was tested and works, showing the recorded Transaction. Once forwarding is registered the step is email-setup until the first automatic capture arrives. When the User declines that offer, call again with emailCapture=declined so the suggestion stops for this conversation. The step is done only after the first automatic capture."
    )
    .annotateMerge(onboardingRead)
);
