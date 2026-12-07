import { Data, Match, Option } from "effect";
import { dayMs } from "~/core/_shared/time";
import { TranscriptText } from "~/core/agent/contract";
import type { OAuthConnectionId } from "~/core/oauth-agents/contract";
import {
  type CapFacts,
  Notice,
  type NoticeAdmission,
  NoticeDecision,
  type NoticeFacts,
  NoticeMessage,
  type NoticeSchedule,
} from "./contract";

const daysPerWeek = 7;

const weekMs = daysPerWeek * dayMs;

const linkingLeadDays = 3;

const linkingLeadMs = linkingLeadDays * dayMs;

export const oauthConnectionExpiryLeadMs = 3 * dayMs;

export const trialPeriodEndingLeadMs = dayMs;

const firstRetryMs = 1000;

const longestRetryMs = 3_600_000;

const unsupportedSenderCap = 3;

const gmailVerificationCap = 5;

const welcomeText = TranscriptText.make(
  "¡Listo! Ya tienes tu cuenta en Fidy. Cuéntame tus gastos como se los contarías a un amigo y yo los registro.\n\nPrueba: *almuerzo 25 mil*"
);

const connectedText = TranscriptText.make(
  "¡Listo! Este WhatsApp ya está conectado a tu cuenta de Fidy. Escríbeme tus gastos cuando quieras, por ejemplo: *almuerzo 25 mil*"
);

const supportedSendersChangedText = TranscriptText.make(
  "Cambiaron los remitentes compatibles con el reenvío automático. Para seguir registrando tus gastos por correo, actualiza el filtro de Gmail con los remitentes actuales."
);

type Timing = Omit<NoticeSchedule, "naturalKey">;

type Policy = Readonly<{
  message: NoticeMessage;
  naturalKey: string;
  timing: (stagedAt: number) => Timing;
  daytime: boolean;
  dailyCap: Option.Option<number>;
}>;

type StagedNotice = Readonly<{ notice: Notice; stagedAt: number }>;

type Attempt = Readonly<{ now: number; attempts: number }>;

const retained =
  (expiresMs: number, retainMs: number) =>
  (stagedAt: number): Timing => ({
    notBefore: stagedAt,
    expiresAt: stagedAt + expiresMs,
    retainUntil: stagedAt + retainMs,
  });

const windowText = (text: TranscriptText, naturalKey: string): Policy => ({
  message: NoticeMessage.Text({ text }),
  naturalKey,
  timing: retained(dayMs, weekMs),
  daytime: false,
  dailyCap: Option.none(),
});

const expiryWarning = (notice: {
  readonly naturalKey: string;
  readonly template: "OAuthConnectionExpiring" | "TrialPeriodEnding";
  readonly notBefore: number;
  readonly expiresAt: number;
}): Policy => ({
  message: NoticeMessage.Template({ template: notice.template }),
  naturalKey: notice.naturalKey,
  timing: () => ({
    notBefore: notice.notBefore,
    expiresAt: notice.expiresAt,
    retainUntil: notice.expiresAt,
  }),
  daytime: true,
  dailyCap: Option.none(),
});

const policyOf = (notice: Notice): Policy =>
  Notice.match(notice, {
    Welcome: () => windowText(welcomeText, ""),
    WhatsAppConnected: () => windowText(connectedText, ""),
    ForwardingAddress: ({ address, enablement }) => windowText(address, enablement),
    ManualForwardOutcome: ({ text, receipt }) => windowText(text, receipt),
    UnsupportedSender: ({ text, digest }) => ({
      ...windowText(text, digest),
      timing: retained(dayMs, dayMs),
      dailyCap: Option.some(unsupportedSenderCap),
    }),
    GmailForwardingVerified: ({ digest }) => ({
      message: NoticeMessage.Template({ template: "GmailForwardingVerified" }),
      naturalKey: digest,
      timing: retained(weekMs, weekMs),
      daytime: false,
      dailyCap: Option.some(gmailVerificationCap),
    }),
    ProviderLinkReminder: ({ trialEndsAt }) => ({
      message: NoticeMessage.Template({ template: "ProviderLinkReminder" }),
      naturalKey: String(trialEndsAt),
      timing: () => ({
        notBefore: trialEndsAt - linkingLeadMs,
        expiresAt: trialEndsAt,
        retainUntil: trialEndsAt,
      }),
      daytime: true,
      dailyCap: Option.none(),
    }),
    SupportedSendersChanged: ({ revision }) => ({
      message: NoticeMessage.Text({ text: supportedSendersChangedText }),
      naturalKey: revision,
      timing: retained(weekMs, weekMs),
      daytime: false,
      dailyCap: Option.none(),
    }),
    OAuthConnectionExpiring: ({ connectionId, expiresAt }) =>
      expiryWarning({
        naturalKey: connectionId,
        template: "OAuthConnectionExpiring",
        notBefore: expiresAt - oauthConnectionExpiryLeadMs,
        expiresAt,
      }),
    TrialPeriodEnding: ({ trialEndsAt }) =>
      expiryWarning({
        naturalKey: String(trialEndsAt),
        template: "TrialPeriodEnding",
        notBefore: trialEndsAt - trialPeriodEndingLeadMs,
        expiresAt: trialEndsAt,
      }),
    CaptureNeedsReview: ({ item }) => ({
      message: NoticeMessage.Template({ template: "CaptureNeedsReview" }),
      naturalKey: item,
      timing: retained(dayMs, weekMs),
      daytime: false,
      dailyCap: Option.none(),
    }),
  });

export type NoticeStaleness = Data.TaggedEnum<{
  Always: {};
  ProviderLink: { readonly trialEndsAt: number };
  TrialPeriod: { readonly trialEndsAt: number };
  OAuthConnection: {
    readonly connectionId: OAuthConnectionId;
    readonly expiresAt: number;
  };
}>;

export const NoticeStaleness = Data.taggedEnum<NoticeStaleness>();

const always = NoticeStaleness.Always();

export const noticeStaleness = (notice: Notice): NoticeStaleness =>
  Notice.match(notice, {
    Welcome: () => always,
    ForwardingAddress: () => always,
    ManualForwardOutcome: () => always,
    UnsupportedSender: () => always,
    GmailForwardingVerified: () => always,
    SupportedSendersChanged: () => always,
    CaptureNeedsReview: () => always,
    WhatsAppConnected: () => always,
    ProviderLinkReminder: ({ trialEndsAt }) => NoticeStaleness.ProviderLink({ trialEndsAt }),
    TrialPeriodEnding: ({ trialEndsAt }) => NoticeStaleness.TrialPeriod({ trialEndsAt }),
    OAuthConnectionExpiring: ({ connectionId, expiresAt }) =>
      NoticeStaleness.OAuthConnection({ connectionId, expiresAt }),
  });

export const composeNoticeMessage = (notice: Notice): NoticeMessage => policyOf(notice).message;

export const scheduleNotice = ({ notice, stagedAt }: StagedNotice): NoticeSchedule => {
  const policy = policyOf(notice);

  return { naturalKey: policy.naturalKey, ...policy.timing(stagedAt) };
};

export const decideNoticeAdmission = (facts: CapFacts): NoticeAdmission => {
  if (facts.repeated) return "repeated";
  const today = facts.staged.filter((stagedAt) => stagedAt > facts.now - dayMs).length;

  return Option.match(policyOf(facts.notice).dailyCap, {
    onNone: (): NoticeAdmission => "staged",
    onSome: (cap): NoticeAdmission => (today < cap ? "staged" : "limited"),
  });
};

export const retryNoticeAt = ({ now, attempts }: Attempt): number =>
  now + Math.min(firstRetryMs * 2 ** attempts, longestRetryMs);

const sendText = (facts: NoticeFacts, message: NoticeMessage): NoticeDecision => {
  const windowClosed = Option.match(facts.lastInboundAt, {
    onNone: () => true,
    onSome: (lastInboundAt) => lastInboundAt + dayMs <= facts.now,
  });

  return windowClosed
    ? NoticeDecision.Drop({ outcome: "window_closed" })
    : NoticeDecision.Send({ message });
};

const sendInHours = (facts: NoticeFacts, policy: Policy): NoticeDecision => {
  const send = NoticeDecision.Send({ message: policy.message });

  if (!policy.daytime) return send;

  return Match.value(facts.window).pipe(
    Match.when({ status: "deferred" }, ({ until }) => NoticeDecision.Defer({ until })),
    Match.when({ status: "expired" }, () => NoticeDecision.Drop({ outcome: "expired" })),
    Match.orElse(() => send)
  );
};

export const decideNotice = (facts: NoticeFacts): NoticeDecision => {
  const policy = policyOf(facts.notice);

  if (facts.now >= facts.expiresAt) {
    return NoticeDecision.Drop({ outcome: facts.reachable ? "expired" : "unreachable" });
  }

  if (facts.now < facts.notBefore) return NoticeDecision.Defer({ until: facts.notBefore });

  if (!facts.reachable) return NoticeDecision.Defer({ until: retryNoticeAt(facts) });

  return NoticeMessage.$match(policy.message, {
    Text: (message) => sendText(facts, message),
    Template: () => sendInHours(facts, policy),
  });
};
