import { Data, Schema, type Types } from "effect";
import type { SqlClient } from "effect/sql";
import type { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import {
  BrowserLoginPublicCode,
  LoginConfirmationId,
  LoginConfirmationNumber,
  LoginConfirmationNumbers,
} from "~/browser-login/model.pure";
import { committedPendingAttempt } from "~/directory/directory-contract";
import type { WhatsAppInboundContent } from "~/whatsapp/declarations";
import type { StoreCapacity } from "~/runtime/sqlite/sqlite-contract";
import { PhoneSuffix, WhatsAppConnectionSetback } from "./declarations";
import { PendingConsentExchangeId, Sha256Digest } from "~/consent/model.pure";
import { UserId, WhatsAppAddress } from "~/identity/model.pure";
import { CallerRefusal } from "./model.pure";
import { WhatsAppProviderMessageId } from "~/provider-evidence/model.pure";

export class CallerUnavailable extends Data.TaggedError("CallerUnavailable")<{
  readonly cause: unknown;
}> {}

export class RegistrationRefused extends Data.TaggedError("RegistrationRefused") {}

export type CallerAdmissionServices = SqliteClient | SqlClient.SqlClient | StoreCapacity;

export const onboardingSchema = (): ReadonlyArray<string> => [
  "CREATE TABLE onboarding_progress(user_id TEXT PRIMARY KEY REFERENCES users(id),activated_ms INTEGER NOT NULL,email_offer_turn TEXT,next_offer_ms INTEGER NOT NULL,next_offer TEXT CHECK(next_offer IN('weekly-summary','manual-entry-reminder','none'))) STRICT",
  "CREATE INDEX onboarding_next_offer ON onboarding_progress(next_offer_ms) WHERE next_offer IS NULL",
];

export const whatsappConnectionSchema = (): ReadonlyArray<string> => [
  `CREATE TABLE whatsapp_connections(user_id TEXT PRIMARY KEY REFERENCES users(id),session_id TEXT NOT NULL,code_digest TEXT NOT NULL CHECK(length(code_digest)=64),expires_at_ms INTEGER NOT NULL,
  setback TEXT CHECK(setback IN('declined','already_connected','phone_missing')),
  exchange_id TEXT,portfolio TEXT,bsuid TEXT,endpoint TEXT,phone_suffix TEXT,disclosure_json TEXT,disclosure_message TEXT,decision_message TEXT,decided_at_ms INTEGER,decision_received_at_ms INTEGER,
  CHECK((exchange_id IS NULL)=(decision_message IS NULL) AND (exchange_id IS NULL)=(portfolio IS NULL) AND (exchange_id IS NULL)=(disclosure_json IS NULL) AND (exchange_id IS NULL)=(phone_suffix IS NULL) AND (setback IS NULL OR exchange_id IS NULL))) STRICT`,
  "CREATE TABLE whatsapp_connection_settlements(user_id TEXT PRIMARY KEY REFERENCES users(id),protocol TEXT NOT NULL CHECK(protocol IN('committed','cancelled')),exchange_id TEXT NOT NULL,expires_at_ms INTEGER NOT NULL) STRICT",
];

const pendingSignup = committedPendingAttempt("e.id");

export const callerExpiryDeadlines = (): ReadonlyArray<string> => [
  "SELECT min(e.expires_at_ms) FROM whatsapp_consent_exchanges e WHERE NOT " + pendingSignup.sql,
  "SELECT min(expires_at_ms) FROM whatsapp_consent_sends",
  "SELECT min(expires_at_ms) FROM whatsapp_connect_codes",
];

export const callerAdmissionUrl = "https://directory.invalid/onboarding/caller";

export const callerReplySentUrl = "https://directory.invalid/onboarding/caller/sent";

export const registerConnectCodeUrl = "https://directory.invalid/onboarding/connection/code";

export const reserveConnectionUrl = "https://directory.invalid/onboarding/connection/reserve";

export const settleConnectionUrl = "https://directory.invalid/onboarding/connection/settle";

export const restoreConnectionUrl = "https://directory.invalid/onboarding/connection/restore";

export const localSignupUrl = "https://user.invalid/onboarding/signup";

export const localConnectionOfferUrl = "https://user.invalid/onboarding/connection/offer";

export const localConnectionSetbackUrl = "https://user.invalid/onboarding/connection/setback";

export const CallerInboundContent = Schema.TaggedUnion({
  Text: { text: Schema.String },
  Accept: {},
  ConfirmationNumberTap: { confirmation: LoginConfirmationId, number: LoginConfirmationNumber },
  Other: {},
});

export const CallerInbound = Schema.Struct({
  caller: WhatsAppAddress,
  message: WhatsAppProviderMessageId,
  replyTo: Schema.OptionFromNullOr(WhatsAppProviderMessageId),
  content: CallerInboundContent,
  phoneSuffix: Schema.OptionFromNullOr(PhoneSuffix),
  occurredAt: Schema.Int,
  receivedAt: Schema.Int,
});

export type CallerInbound = typeof CallerInbound.Type;

export const CallerReplyKind = Schema.Literals([
  "invitation",
  "connection_invitation",
  "declined",
  "connection_declined",
  "confirm_on_web",
  ...CallerRefusal.literals,
]);

export type CallerReplyKind = typeof CallerReplyKind.Type;

export const CallerOutcome = Schema.Literals(["settled", "conflict", "limited"]);

export type CallerOutcome = typeof CallerOutcome.Type;

export const CallerAnswer = Schema.TaggedUnion({
  Routed: { user: UserId },
  Reply: { kind: CallerReplyKind },
  ConfirmLogin: {
    confirmation: LoginConfirmationId,
    publicCode: BrowserLoginPublicCode,
    numbers: LoginConfirmationNumbers,
  },
  LoginReply: { kind: Schema.Literals(["approved", "refused", "limited"]) },
  Answered: { outcome: CallerOutcome },
});

export type CallerAnswer = typeof CallerAnswer.Type;

export type MemberContent = Types.ExcludeTag<
  WhatsAppInboundContent,
  "ConsentChoice" | "ConfirmationNumberTap" | "Other"
>;

export type CallerAdmission = Data.TaggedEnum<{
  Member: { readonly user: UserId; readonly content: MemberContent };
  Answered: { readonly outcome: CallerOutcome | "retry" };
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
  caller: WhatsAppAddress,
  consent: ConsentEvidence,
});

export const WhatsAppConnectionOffer = Schema.Struct({
  user: UserId,
  code: Sha256Digest,
  caller: WhatsAppAddress,
  phoneSuffix: PhoneSuffix,
  consent: ConsentEvidence,
});

export const WhatsAppConnectionSetbackReport = Schema.Struct({
  user: UserId,
  code: Sha256Digest,
  setback: WhatsAppConnectionSetback,
});

export const ConnectCodeRegistration = Schema.Struct({
  user: UserId,
  code: Sha256Digest,
  expiresAt: Schema.Int,
});

export const WhatsAppConnectionReservation = Schema.Struct({
  user: UserId,
  exchange: PendingConsentExchangeId,
  caller: WhatsAppAddress,
});

export const WhatsAppConnectionSettlement = Schema.TaggedUnion({
  Committed: { user: UserId, exchange: PendingConsentExchangeId },
  Cancelled: { user: UserId, exchange: Schema.OptionFromNullOr(PendingConsentExchangeId) },
});
