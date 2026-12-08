import { Data, type Option, Schema } from "effect";
import type { IanaTimeZone } from "~/core/_shared/context";
import type { DeliveryWindow } from "~/core/_shared/time";
import type {
  DisclosureRevision,
  PendingConsentExchangeId,
  Sha256Digest,
} from "~/core/consent/contract";
import type { UserId, WhatsAppBusinessPhoneNumberId } from "~/core/identity/contract";
import type { WhatsAppProviderMessageId } from "~/core/provider-evidence/contract";

export type ConnectionRef = Readonly<{ user: UserId; code: Sha256Digest }>;

export type ConnectCodeLookup = Data.TaggedEnum<{
  Live: ConnectionRef & { readonly expiresAt: number };
  Unusable: {};
  Unverified: ConnectionRef;
}>;

export const ConnectCodeLookup = Data.taggedEnum<ConnectCodeLookup>();

export type CallerContent = Data.TaggedEnum<{
  Text: {};
  Decline: {};
  Accept: {};
  Connect: { readonly lookup: ConnectCodeLookup };
  Other: {};
}>;

export const CallerContent = Data.taggedEnum<CallerContent>();

export type CallerMessage = Readonly<{
  content: CallerContent;
  replyTo: Option.Option<WhatsAppProviderMessageId>;
  endpoint: WhatsAppBusinessPhoneNumberId;
  occurredAt: number;
  followsDisclosure: boolean;
}>;

export type ExchangePurpose = Data.TaggedEnum<{
  Signup: {};
  Connect: { readonly user: UserId; readonly code: Sha256Digest; readonly expiresAt: number };
}>;

export const ExchangePurpose = Data.taggedEnum<ExchangePurpose>();

export type SentInvitation = Readonly<{ outbound: WhatsAppProviderMessageId; sentAt: number }>;

export type CallerState = Data.TaggedEnum<{
  Stranger: {};
  Fenced: {};
  Invited: {
    readonly exchange: PendingConsentExchangeId;
    readonly purpose: ExchangePurpose;
    readonly revision: DisclosureRevision;
    readonly endpoint: WhatsAppBusinessPhoneNumberId;
    readonly expiresAt: number;
    readonly invitation: Option.Option<SentInvitation>;
  };
  Confirming: {
    readonly user: UserId;
    readonly exchange: PendingConsentExchangeId;
    readonly expiresAt: number;
  };
  Reserved: { readonly user: UserId; readonly purpose: ExchangePurpose };
  Member: { readonly user: UserId };
}>;

export const CallerState = Data.taggedEnum<CallerState>();

export type DisclosureRevisions = Readonly<{
  signup: DisclosureRevision;
  connect: DisclosureRevision;
}>;

export type CallerContext = Readonly<{ now: number; revisions: DisclosureRevisions }>;

export type CallerFacts = CallerContext & Readonly<{ state: CallerState; message: CallerMessage }>;

export const CallerRefusal = Schema.Literals([
  "code_refused",
  "phone_missing",
  "connection_expired",
  "already_connected",
]);

export type CallerRefusal = typeof CallerRefusal.Type;

export type CallerStep = Data.TaggedEnum<{
  Route: { readonly user: UserId };
  Ignore: {};
  Conflict: {};
  Invite: {
    readonly purpose: ExchangePurpose;
    readonly reuse: Option.Option<PendingConsentExchangeId>;
  };
  Decline: { readonly close: PendingConsentExchangeId; readonly purpose: ExchangePurpose };
  Refuse: {
    readonly reply: CallerRefusal;
    readonly connection: Option.Option<ConnectionRef>;
    readonly close: Option.Option<PendingConsentExchangeId>;
  };
  AwaitConfirmation: {};
  Accept: { readonly exchange: PendingConsentExchangeId; readonly purpose: ExchangePurpose };
  Resume: { readonly user: UserId; readonly purpose: ExchangePurpose };
}>;

export const CallerStep = Data.taggedEnum<CallerStep>();

export type NextDayOffer = "weekly-summary" | "manual-entry-reminder";

export type NextDayFacts = Readonly<{
  now: number;
  due: number;
  automaticForwarding: boolean;
  whatsAppIdentity: boolean;
  unansweredSince: Option.Option<number>;
  timeZone: IanaTimeZone;
  window: DeliveryWindow;
}>;

export type NextDayStep = Data.TaggedEnum<{
  Sleep: { readonly until: number };
  Offer: { readonly kind: NextDayOffer };
  Drop: {};
}>;

export const NextDayStep = Data.taggedEnum<NextDayStep>();

export const OnboardingStep = Schema.Literals([
  "first-expense",
  "email-capture",
  "email-setup",
  "quiet",
  "done",
]);

export type OnboardingStep = typeof OnboardingStep.Type;

export type OnboardingFacts = Readonly<{
  activated: boolean;
  forwardingRegistered: boolean;
  automaticCapture: boolean;
  emailCaptureDeclined: boolean;
}>;
