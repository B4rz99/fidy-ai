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

export type NoticeFreshnessDependency = Data.TaggedEnum<{
  Independent: {};
  ProviderLink: { readonly trialEndsAt: number };
  TrialPeriod: { readonly trialEndsAt: number };
  OAuthConnection: {
    readonly connectionId: OAuthConnectionId;
    readonly expiresAt: number;
  };
}>;

export const NoticeFreshnessDependency = Data.taggedEnum<NoticeFreshnessDependency>();

const independent = NoticeFreshnessDependency.Independent();

export type NoticePolicy = Readonly<{
  message: NoticeMessage;
  naturalKey: string;
  timing: (stagedAt: number) => Timing;
  daytime: boolean;
  dailyCap: Option.Option<number>;
  agentVisible: boolean;
  wantedWhile: NoticeFreshnessDependency;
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

const windowText = (text: TranscriptText, naturalKey: string): NoticePolicy => ({
  message: NoticeMessage.Text({ text }),
  naturalKey,
  timing: retained(dayMs, weekMs),
  daytime: false,
  dailyCap: Option.none(),
  agentVisible: true,
  wantedWhile: independent,
});

const expiryWarning = (notice: {
  readonly naturalKey: string;
  readonly template: "OAuthConnectionExpiring" | "TrialPeriodEnding";
  readonly notBefore: number;
  readonly expiresAt: number;
  readonly wantedWhile: NoticeFreshnessDependency;
}): NoticePolicy => ({
  message: NoticeMessage.Template({ template: notice.template }),
  naturalKey: notice.naturalKey,
  timing: () => ({
    notBefore: notice.notBefore,
    expiresAt: notice.expiresAt,
    retainUntil: notice.expiresAt,
  }),
  daytime: true,
  dailyCap: Option.none(),
  agentVisible: true,
  wantedWhile: notice.wantedWhile,
});

const unsupportedSender = (text: TranscriptText, digest: string): NoticePolicy => ({
  ...windowText(text, digest),
  timing: retained(dayMs, dayMs),
  dailyCap: Option.some(unsupportedSenderCap),
});

const gmailVerification = (digest: string): NoticePolicy => ({
  message: NoticeMessage.Template({ template: "GmailForwardingVerified" }),
  naturalKey: digest,
  timing: retained(weekMs, weekMs),
  daytime: false,
  dailyCap: Option.some(gmailVerificationCap),
  agentVisible: true,
  wantedWhile: independent,
});

const linkReminder = (trialEndsAt: number): NoticePolicy => ({
  message: NoticeMessage.Template({ template: "ProviderLinkReminder" }),
  naturalKey: String(trialEndsAt),
  timing: () => ({
    notBefore: trialEndsAt - linkingLeadMs,
    expiresAt: trialEndsAt,
    retainUntil: trialEndsAt,
  }),
  daytime: true,
  dailyCap: Option.none(),
  agentVisible: true,
  wantedWhile: NoticeFreshnessDependency.ProviderLink({ trialEndsAt }),
});

const sendersChanged = (revision: string): NoticePolicy => ({
  message: NoticeMessage.Text({ text: supportedSendersChangedText }),
  naturalKey: revision,
  timing: retained(weekMs, weekMs),
  daytime: false,
  dailyCap: Option.none(),
  agentVisible: true,
  wantedWhile: independent,
});

const captureReview = (item: string): NoticePolicy => ({
  message: NoticeMessage.Template({ template: "CaptureNeedsReview" }),
  naturalKey: item,
  timing: retained(dayMs, weekMs),
  daytime: false,
  dailyCap: Option.none(),
  agentVisible: true,
  wantedWhile: independent,
});

export const noticePolicy = (notice: Notice): NoticePolicy =>
  Notice.match(notice, {
    Welcome: () => windowText(welcomeText, ""),
    WhatsAppConnected: () => ({ ...windowText(connectedText, ""), agentVisible: false }),
    ForwardingAddress: ({ address, enablement }) => windowText(address, enablement),
    ManualForwardOutcome: ({ text, receipt }) => windowText(text, receipt),
    UnsupportedSender: ({ text, digest }) => unsupportedSender(text, digest),
    GmailForwardingVerified: ({ digest }) => gmailVerification(digest),
    ProviderLinkReminder: ({ trialEndsAt }) => linkReminder(trialEndsAt),
    SupportedSendersChanged: ({ revision }) => sendersChanged(revision),
    OAuthConnectionExpiring: ({ connectionId, expiresAt }) =>
      expiryWarning({
        naturalKey: connectionId,
        template: "OAuthConnectionExpiring",
        notBefore: expiresAt - oauthConnectionExpiryLeadMs,
        expiresAt,
        wantedWhile: NoticeFreshnessDependency.OAuthConnection({ connectionId, expiresAt }),
      }),
    TrialPeriodEnding: ({ trialEndsAt }) =>
      expiryWarning({
        naturalKey: String(trialEndsAt),
        template: "TrialPeriodEnding",
        notBefore: trialEndsAt - trialPeriodEndingLeadMs,
        expiresAt: trialEndsAt,
        wantedWhile: NoticeFreshnessDependency.TrialPeriod({ trialEndsAt }),
      }),
    CaptureNeedsReview: ({ item }) => captureReview(item),
  });

export const composeNoticeMessage = (notice: Notice): NoticeMessage => noticePolicy(notice).message;

export const scheduleNotice = ({ notice, stagedAt }: StagedNotice): NoticeSchedule => {
  const policy = noticePolicy(notice);

  return { naturalKey: policy.naturalKey, ...policy.timing(stagedAt) };
};

export const decideNoticeAdmission = (facts: CapFacts): NoticeAdmission => {
  if (facts.repeated) return "repeated";
  const today = facts.staged.filter((stagedAt) => stagedAt > facts.now - dayMs).length;

  return Option.match(noticePolicy(facts.notice).dailyCap, {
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

const sendInHours = (facts: NoticeFacts, policy: NoticePolicy): NoticeDecision => {
  const send = NoticeDecision.Send({ message: policy.message });

  if (!policy.daytime) return send;

  return Match.value(facts.window).pipe(
    Match.when({ status: "deferred" }, ({ until }) => NoticeDecision.Defer({ until })),
    Match.when({ status: "expired" }, () => NoticeDecision.Drop({ outcome: "expired" })),
    Match.orElse(() => send)
  );
};

export const decideNotice = (facts: NoticeFacts): NoticeDecision => {
  const policy = noticePolicy(facts.notice);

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
