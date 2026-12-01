import { Data, type Option } from "effect";
import type { IanaTimeZone } from "~/core/_shared/context";
import type { PendingConsentExchangeId, Sha256Digest } from "~/core/consent/contract";
import type { UserId, WhatsAppBusinessPhoneNumberId } from "~/core/identity/contract";
import type { WhatsAppProviderMessageId } from "~/core/provider-evidence/contract";

export type ConnectCodeLookup = Data.TaggedEnum<{
  Live: { readonly user: UserId; readonly code: Sha256Digest };
  Unusable: {};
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
}>;

export type ExchangePurpose = Data.TaggedEnum<{
  Signup: {};
  Connect: { readonly user: UserId; readonly code: Sha256Digest };
}>;

export const ExchangePurpose = Data.taggedEnum<ExchangePurpose>();

export type SentInvitation = Readonly<{ outbound: WhatsAppProviderMessageId; sentAt: number }>;

export type CallerState = Data.TaggedEnum<{
  Stranger: {};
  Fenced: {};
  Invited: {
    readonly exchange: PendingConsentExchangeId;
    readonly purpose: ExchangePurpose;
    readonly revision: string;
    readonly endpoint: WhatsAppBusinessPhoneNumberId;
    readonly expiresAt: number;
    readonly invitation: Option.Option<SentInvitation>;
  };
  Confirming: { readonly user: UserId; readonly expiresAt: number };
  Reserved: { readonly user: UserId; readonly purpose: ExchangePurpose };
  Member: { readonly user: UserId };
}>;

export const CallerState = Data.taggedEnum<CallerState>();

export type CallerContext = Readonly<{ now: number; revision: string }>;

export type CallerFacts = CallerContext & Readonly<{ state: CallerState; message: CallerMessage }>;

export type CallerRefusal = "code_refused" | "already_connected";

export type CallerStep = Data.TaggedEnum<{
  Route: { readonly user: UserId };
  Ignore: {};
  Conflict: {};
  Invite: {
    readonly purpose: ExchangePurpose;
    readonly reuse: Option.Option<PendingConsentExchangeId>;
  };
  Decline: { readonly close: Option.Option<PendingConsentExchangeId> };
  Refuse: { readonly reply: CallerRefusal };
  AwaitConfirmation: {};
  Accept: { readonly exchange: PendingConsentExchangeId; readonly purpose: ExchangePurpose };
  Resume: { readonly user: UserId; readonly purpose: ExchangePurpose };
}>;

export const CallerStep = Data.taggedEnum<CallerStep>();

export type TrialPeriodWindow = Readonly<{ startsAt: number; endsAt: number }>;

export type NextDayOffer = "weekly-summary" | "manual-entry-reminder";

export type NextDayFacts = Readonly<{
  now: number;
  due: number;
  automaticForwarding: boolean;
  unansweredSince: Option.Option<number>;
  timeZone: IanaTimeZone;
}>;

export type NextDayStep = Data.TaggedEnum<{
  Sleep: { readonly until: number };
  Offer: { readonly kind: NextDayOffer };
}>;

export const NextDayStep = Data.taggedEnum<NextDayStep>();
