import { Data, type Option, Schema } from "effect";
import type { IanaTimeZone } from "~/kernel/context.pure";
import type { DeliveryWindow } from "~/kernel/time.pure";
import { TranscriptText } from "~/agent/model.pure";
import { NeedsReviewItemId } from "~/ingestion/model.pure";
import { Sha256Digest } from "~/consent/model.pure";
import { OAuthConnectionId } from "~/oauth-agents/model.pure";

export const NoticeId = Schema.String.check(Schema.isUUID())
  .pipe(Schema.brand("NoticeId"))
  .annotate({ identifier: "NoticeId" });

export type NoticeId = typeof NoticeId.Type;

export const Notice = Schema.TaggedUnion({
  Welcome: {},
  WhatsAppConnected: {},
  ForwardingAddress: { enablement: Schema.String.check(Schema.isUUID()), address: TranscriptText },
  ManualForwardOutcome: { receipt: Schema.String.check(Schema.isUUID()), text: TranscriptText },
  UnsupportedSender: { digest: Sha256Digest, text: TranscriptText },
  GmailForwardingVerified: { digest: Sha256Digest },
  ProviderLinkReminder: { trialEndsAt: Schema.Int },
  SupportedSendersChanged: { revision: Schema.NonEmptyString, criteria: Schema.NonEmptyString },
  OAuthConnectionExpiring: {
    connectionId: OAuthConnectionId,
    expiresAt: Schema.Int,
    reconnectPath: Schema.String,
  },
  TrialPeriodEnding: { trialEndsAt: Schema.Int },
  CaptureNeedsReview: { item: NeedsReviewItemId },
});

export type Notice = typeof Notice.Type;

export type NoticeKind = Notice["_tag"];

export type TemplateNoticeKind = Extract<
  NoticeKind,
  | "GmailForwardingVerified"
  | "ProviderLinkReminder"
  | "OAuthConnectionExpiring"
  | "TrialPeriodEnding"
  | "CaptureNeedsReview"
>;

export type NoticeMessage = Data.TaggedEnum<{
  Text: { readonly text: TranscriptText };
  Template: { readonly template: TemplateNoticeKind };
}>;

export const NoticeMessage = Data.taggedEnum<NoticeMessage>();

export type NoticeAdmission = "staged" | "repeated" | "limited";

export const NoticeOutcome = Schema.Literals([
  "accepted",
  "rejected",
  "ambiguous",
  "window_closed",
  "withdrawn",
  "unreachable",
  "expired",
]);

export type NoticeOutcome = typeof NoticeOutcome.Type;

export type NoticeSchedule = Readonly<{
  naturalKey: string;
  notBefore: number;
  expiresAt: number;
  retainUntil: number;
}>;

export type NoticeFacts = Readonly<{
  notice: Notice;
  now: number;
  notBefore: number;
  expiresAt: number;
  attempts: number;
  reachable: boolean;
  lastInboundAt: Option.Option<number>;
  timeZone: IanaTimeZone;
  window: DeliveryWindow;
}>;

export type NoticeDecision = Data.TaggedEnum<{
  Send: { readonly message: NoticeMessage };
  Defer: { readonly until: number };
  Drop: { readonly outcome: Extract<NoticeOutcome, "window_closed" | "unreachable" | "expired"> };
}>;

export const NoticeDecision = Data.taggedEnum<NoticeDecision>();

export type CapFacts = Readonly<{
  notice: Notice;
  now: number;
  repeated: boolean;
  staged: ReadonlyArray<number>;
}>;
