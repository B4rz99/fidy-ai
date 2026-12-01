import { Data, Schema, type Types } from "effect";
import type { WhatsAppInboundContent } from "../../src/shell/channels/whatsapp/contract";
import { PendingConsentExchangeId, Sha256Digest } from "../../src/core/consent/contract";
import {
  UserId,
  WhatsAppBusinessPhoneNumberId,
  WhatsAppBusinessPortfolioId,
  WhatsAppBusinessScopedUserId,
} from "../../src/core/identity/contract";
import { WhatsAppProviderMessageId } from "../../src/core/provider-evidence/contract";

export const onboardingSchema = (): ReadonlyArray<string> => [
  "CREATE TABLE onboarding_progress(user_id TEXT PRIMARY KEY REFERENCES users(id),activated_ms INTEGER NOT NULL,email_offer_turn TEXT,next_offer_ms INTEGER NOT NULL,next_offer TEXT CHECK(next_offer IN('weekly-summary','manual-entry-reminder','none'))) STRICT",
  "CREATE INDEX onboarding_next_offer ON onboarding_progress(next_offer_ms) WHERE next_offer IS NULL",
];

export const whatsappConnectionSchema = (): ReadonlyArray<string> => [
  `CREATE TABLE whatsapp_connections(user_id TEXT PRIMARY KEY REFERENCES users(id),session_id TEXT NOT NULL,code_digest TEXT NOT NULL,expires_at_ms INTEGER NOT NULL,
  exchange_id TEXT,portfolio TEXT,bsuid TEXT,endpoint TEXT,phone_suffix TEXT,disclosure_json TEXT,disclosure_message TEXT,decision_message TEXT,decided_at_ms INTEGER,decision_received_at_ms INTEGER,
  CHECK((exchange_id IS NULL)=(decision_message IS NULL) AND (exchange_id IS NULL)=(portfolio IS NULL) AND (exchange_id IS NULL)=(disclosure_json IS NULL))) STRICT`,
];

export const callerExpiryDeadlines = (): ReadonlyArray<string> => [
  "SELECT min(e.expires_at_ms) FROM whatsapp_consent_exchanges e WHERE NOT EXISTS(SELECT 1 FROM whatsapp_routes w WHERE w.attempt_id=e.id AND w.established=0)",
  "SELECT min(expires_at_ms) FROM whatsapp_consent_sends",
  "SELECT min(expires_at_ms) FROM whatsapp_connect_codes",
];

export const callerAdmissionUrl = "https://directory.invalid/onboarding/caller";

export const callerReplySentUrl = "https://directory.invalid/onboarding/caller/sent";

export const registerConnectCodeUrl = "https://directory.invalid/onboarding/connection/code";

export const reserveConnectionUrl = "https://directory.invalid/onboarding/connection/reserve";

export const settleConnectionUrl = "https://directory.invalid/onboarding/connection/settle";

export const localSignupUrl = "https://user.invalid/onboarding/signup";

export const localConnectionOfferUrl = "https://user.invalid/onboarding/connection/offer";

export const WhatsAppCaller = Schema.Struct({
  portfolio: WhatsAppBusinessPortfolioId,
  bsuid: WhatsAppBusinessScopedUserId,
  endpoint: WhatsAppBusinessPhoneNumberId,
});

export type WhatsAppCaller = typeof WhatsAppCaller.Type;

export const PhoneSuffix = Schema.String.check(Schema.isPattern(/^[0-9]{4}$/u));

export const CallerInboundContent = Schema.TaggedUnion({
  Text: { text: Schema.String },
  Accept: {},
  Other: {},
});

export const CallerInbound = Schema.Struct({
  caller: WhatsAppCaller,
  message: WhatsAppProviderMessageId,
  digest: Sha256Digest,
  replyTo: Schema.OptionFromNullOr(WhatsAppProviderMessageId),
  content: CallerInboundContent,
  phoneSuffix: Schema.OptionFromNullOr(PhoneSuffix),
  occurredAt: Schema.Int,
  receivedAt: Schema.Int,
});

export type CallerInbound = typeof CallerInbound.Type;

export const CallerReplyKind = Schema.Literals([
  "invitation",
  "declined",
  "code_refused",
  "already_connected",
  "confirm_on_web",
]);

export type CallerReplyKind = typeof CallerReplyKind.Type;

export const CallerAnswer = Schema.TaggedUnion({
  Routed: { user: UserId },
  Reply: { kind: CallerReplyKind },
  Answered: { outcome: Schema.Literals(["settled", "conflict", "limited"]) },
});

export type CallerAnswer = typeof CallerAnswer.Type;

export type MemberContent = Types.ExcludeTag<WhatsAppInboundContent, "ConsentChoice" | "Other">;

export type CallerAdmission = Data.TaggedEnum<{
  Member: { readonly user: UserId; readonly content: MemberContent };
  Answered: { readonly outcome: "settled" | "conflict" | "limited" | "retry" };
}>;

export const CallerAdmission = Data.taggedEnum<CallerAdmission>();

export const CallerReplySent = Schema.Struct({
  inbound: WhatsAppProviderMessageId,
  outbound: Schema.OptionFromNullOr(WhatsAppProviderMessageId),
});

export const ConsentEvidence = Schema.Struct({
  exchange: PendingConsentExchangeId,
  disclosure: Schema.String,
  disclosureMessage: WhatsAppProviderMessageId,
  decisionMessage: WhatsAppProviderMessageId,
  decidedAt: Schema.Int,
  receivedAt: Schema.Int,
});

export const SignupReservation = Schema.Struct({
  user: UserId,
  caller: WhatsAppCaller,
  consent: ConsentEvidence,
});

export const ConnectionOffer = Schema.Struct({
  user: UserId,
  code: Sha256Digest,
  caller: WhatsAppCaller,
  phoneSuffix: Schema.OptionFromNullOr(PhoneSuffix),
  consent: ConsentEvidence,
});

export const ConnectCodeRegistration = Schema.Struct({
  user: UserId,
  code: Sha256Digest,
  expiresAt: Schema.Int,
});

export const ConnectionReservation = Schema.Struct({
  user: UserId,
  exchange: PendingConsentExchangeId,
  caller: WhatsAppCaller,
});

export const ConnectionSettlement = Schema.Struct({
  user: UserId,
  exchange: PendingConsentExchangeId,
  decision: Schema.Literals(["committed", "cancelled"]),
});
