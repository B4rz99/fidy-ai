import { expect, it } from "@effect/vitest";
import { Option } from "effect";
import { IanaTimeZone } from "~/core/_shared/context";
import { TranscriptText } from "~/core/agent/contract";
import { Sha256Digest } from "~/core/consent/contract";
import { NeedsReviewItemId } from "~/core/ingestion/contract";
import {
  Notice,
  NoticeDecision,
  type NoticeFacts,
  type NoticeKind,
  NoticeMessage,
} from "~/core/notices/contract";
import { OAuthConnectionId } from "~/core/oauth-agents/contract";
import {
  NoticeFreshnessDependency,
  composeNoticeMessage,
  decideNotice,
  decideNoticeAdmission,
  noticePolicy,
  scheduleNotice,
} from "~/core/notices/operations";

const hourMs = 3_600_000;

const dayMs = 24 * hourMs;

const now = Date.parse("2026-03-10T15:00:00Z");

const outcome = TranscriptText.make("Registré un gasto de $25.000 en Almuerzo.");

const facts = (overrides: Partial<NoticeFacts> = {}): NoticeFacts => ({
  notice: Notice.cases.ManualForwardOutcome.make({
    receipt: "6f1c2a52-6f43-4d70-9d2f-0b6e8b5d6f21",
    text: outcome,
  }),
  now,
  notBefore: now - hourMs,
  expiresAt: now + dayMs,
  attempts: 0,
  reachable: true,
  lastInboundAt: Option.some(now - 2 * hourMs),
  timeZone: IanaTimeZone.make("America/Bogota"),
  window: { status: "ready" },
  ...overrides,
});

it("sends window text while the User's last message is under 24 hours old", () => {
  const sent = NoticeDecision.Send({ message: NoticeMessage.Text({ text: outcome }) });

  expect(decideNotice(facts())).toEqual(sent);
  expect(decideNotice(facts({ lastInboundAt: Option.some(now - dayMs + 1) }))).toEqual(sent);
});

it("drops window text once 24 hours have passed since the User's last message, never falling back to a template", () => {
  expect(decideNotice(facts({ lastInboundAt: Option.some(now - dayMs) }))).toEqual(
    NoticeDecision.Drop({ outcome: "window_closed" })
  );
  expect(decideNotice(facts({ lastInboundAt: Option.none() }))).toEqual(
    NoticeDecision.Drop({ outcome: "window_closed" })
  );
});

it("sends the Gmail verification template 30 hours after the User's last message", () => {
  const verified = Notice.cases.GmailForwardingVerified.make({
    digest: Sha256Digest.make("a".repeat(64)),
  });

  expect(
    decideNotice(facts({ notice: verified, lastInboundAt: Option.some(now - 30 * hourMs) }))
  ).toEqual(
    NoticeDecision.Send({
      message: NoticeMessage.Template({ template: "GmailForwardingVerified" }),
    })
  );
});

it("waits for a Notice's earliest instant and drops it once it expires", () => {
  expect(decideNotice(facts({ notBefore: now + hourMs }))).toEqual(
    NoticeDecision.Defer({ until: now + hourMs })
  );
  expect(decideNotice(facts({ expiresAt: now }))).toEqual(
    NoticeDecision.Drop({ outcome: "expired" })
  );
});

it("follows the shell's delivery window for the trial-end linking reminder", () => {
  const trialEndsAt = Date.parse("2026-03-12T12:00:00Z");
  const reminder = Notice.cases.ProviderLinkReminder.make({ trialEndsAt });
  const midnight = Date.parse("2026-03-10T05:00:00Z");
  const nextMorning = Date.parse("2026-03-10T14:00:00Z");
  const reminderFacts = { notice: reminder, notBefore: midnight, expiresAt: trialEndsAt };

  expect(
    decideNotice(
      facts({
        ...reminderFacts,
        now: midnight,
        window: { status: "deferred", until: nextMorning },
      })
    )
  ).toEqual(NoticeDecision.Defer({ until: nextMorning }));
  expect(decideNotice(facts({ ...reminderFacts, now }))).toEqual(
    NoticeDecision.Send({ message: NoticeMessage.Template({ template: "ProviderLinkReminder" }) })
  );
  expect(
    decideNotice(
      facts({
        ...reminderFacts,
        now: Date.parse("2026-03-12T01:00:00Z"),
        window: { status: "expired" },
      })
    )
  ).toEqual(NoticeDecision.Drop({ outcome: "expired" }));
});

it("schedules the trial-end linking reminder for the last three days of the TrialPeriod", () => {
  const trialEndsAt = now + 7 * dayMs;

  expect(
    scheduleNotice({
      notice: Notice.cases.ProviderLinkReminder.make({ trialEndsAt }),
      stagedAt: now,
    })
  ).toEqual({
    naturalKey: String(trialEndsAt),
    notBefore: now + 4 * dayMs,
    expiresAt: trialEndsAt,
    retainUntil: trialEndsAt,
  });
});

it("schedules lifecycle warnings before their OAuthConnection or TrialPeriod expires", () => {
  const connectionId = OAuthConnectionId.make("10000000-0000-4000-8000-000000000901");
  const expiresAt = now + 30 * dayMs;

  const connection = Notice.cases.OAuthConnectionExpiring.make({
    connectionId,
    expiresAt,
    reconnectPath: "https://api.fidyapp.com/mcp",
  });

  const ending = Notice.cases.TrialPeriodEnding.make({ trialEndsAt: expiresAt });

  expect(scheduleNotice({ notice: connection, stagedAt: now })).toEqual({
    naturalKey: connectionId,
    notBefore: expiresAt - 3 * dayMs,
    expiresAt,
    retainUntil: expiresAt,
  });
  expect(composeNoticeMessage(connection)).toEqual(
    NoticeMessage.Template({ template: "OAuthConnectionExpiring" })
  );
  expect(scheduleNotice({ notice: ending, stagedAt: now })).toEqual({
    naturalKey: String(expiresAt),
    notBefore: expiresAt - dayMs,
    expiresAt,
    retainUntil: expiresAt,
  });
  expect(composeNoticeMessage(ending)).toEqual(
    NoticeMessage.Template({ template: "TrialPeriodEnding" })
  );
});

it("schedules the capture review announcement with the review item as its natural key", () => {
  const item = NeedsReviewItemId.make("10000000-0000-4000-8000-000000000902");

  const notice = Notice.cases.CaptureNeedsReview.make({ item });

  expect(scheduleNotice({ notice, stagedAt: now })).toEqual({
    naturalKey: item,
    notBefore: now,
    expiresAt: now + dayMs,
    retainUntil: now + 7 * dayMs,
  });
  expect(composeNoticeMessage(notice)).toEqual(
    NoticeMessage.Template({ template: "CaptureNeedsReview" })
  );
});

it("expires window text after a day and remembers a Gmail verification for a week", () => {
  const digest = Sha256Digest.make("b".repeat(64));

  expect(scheduleNotice({ notice: facts().notice, stagedAt: now })).toEqual({
    naturalKey: "6f1c2a52-6f43-4d70-9d2f-0b6e8b5d6f21",
    notBefore: now,
    expiresAt: now + dayMs,
    retainUntil: now + 7 * dayMs,
  });
  expect(
    scheduleNotice({ notice: Notice.cases.GmailForwardingVerified.make({ digest }), stagedAt: now })
  ).toEqual({
    naturalKey: digest,
    notBefore: now,
    expiresAt: now + 7 * dayMs,
    retainUntil: now + 7 * dayMs,
  });
  expect(scheduleNotice({ notice: Notice.cases.Welcome.make({}), stagedAt: now }).naturalKey).toBe(
    ""
  );
});

it("keys the supported-senders-changed Notice by its filter revision and keeps it for a week", () => {
  const changed = Notice.cases.SupportedSendersChanged.make({
    revision: "senders-1a2b3c4d",
    criteria: "from:(BBVA@bbvanet.com.co)",
  });

  expect(scheduleNotice({ notice: changed, stagedAt: now })).toEqual({
    naturalKey: "senders-1a2b3c4d",
    notBefore: now,
    expiresAt: now + 7 * dayMs,
    retainUntil: now + 7 * dayMs,
  });
  expect(decideNotice(facts({ notice: changed }))).toEqual(
    NoticeDecision.Send({
      message: NoticeMessage.Text({
        text: TranscriptText.make(
          "Cambiaron los remitentes compatibles con el reenvío automático. Para seguir registrando tus gastos por correo, actualiza el filtro de Gmail con los remitentes actuales."
        ),
      }),
    })
  );
});

it("caps unsupported-sender Notices at three and Gmail verifications at five in any 24 hours", () => {
  const unsupported = Notice.cases.UnsupportedSender.make({
    digest: Sha256Digest.make("c".repeat(64)),
    text: outcome,
  });

  const verified = Notice.cases.GmailForwardingVerified.make({
    digest: Sha256Digest.make("d".repeat(64)),
  });

  const recent = (count: number): ReadonlyArray<number> =>
    Array.from({ length: count }, (_, index) => now - index * hourMs);

  const cap = { now, repeated: false };

  expect(decideNoticeAdmission({ ...cap, notice: unsupported, staged: recent(2) })).toBe("staged");
  expect(decideNoticeAdmission({ ...cap, notice: unsupported, staged: recent(3) })).toBe("limited");
  expect(
    decideNoticeAdmission({ ...cap, notice: unsupported, staged: [...recent(2), now - dayMs] })
  ).toBe("staged");
  expect(decideNoticeAdmission({ ...cap, notice: verified, staged: recent(4) })).toBe("staged");
  expect(decideNoticeAdmission({ ...cap, notice: verified, staged: recent(5) })).toBe("limited");
  expect(decideNoticeAdmission({ ...cap, notice: facts().notice, staged: recent(40) })).toBe(
    "staged"
  );
  expect(
    decideNoticeAdmission({ now, repeated: true, notice: unsupported, staged: recent(3) })
  ).toBe("repeated");
});

it("sends the Forwarding address alone and Fidy's own welcome and connection copy as window text", () => {
  const address = TranscriptText.make("0a1b2c@fidymail.com");

  const forwarding = Notice.cases.ForwardingAddress.make({
    enablement: "2b0e6a8e-0d1f-4d63-8f5b-6a7c1d2e3f40",
    address,
  });

  expect(composeNoticeMessage(forwarding)).toEqual(NoticeMessage.Text({ text: address }));
  expect(composeNoticeMessage(Notice.cases.Welcome.make({}))).toEqual(
    NoticeMessage.Text({
      text: TranscriptText.make(
        "¡Listo! Ya tienes tu cuenta en Fidy. Cuéntame tus gastos como se los contarías a un amigo y yo los registro.\n\nPrueba: *almuerzo 25 mil*"
      ),
    })
  );
  expect(composeNoticeMessage(Notice.cases.WhatsAppConnected.make({}))).toEqual(
    NoticeMessage.Text({
      text: TranscriptText.make(
        "¡Listo! Este WhatsApp ya está conectado a tu cuenta de Fidy. Escríbeme tus gastos cuando quieras, por ejemplo: *almuerzo 25 mil*"
      ),
    })
  );
});

it("retries an unreachable User with growing backoff and settles it unreachable at expiry", () => {
  expect(decideNotice(facts({ reachable: false, attempts: 0 }))).toEqual(
    NoticeDecision.Defer({ until: now + 1000 })
  );
  expect(decideNotice(facts({ reachable: false, attempts: 3 }))).toEqual(
    NoticeDecision.Defer({ until: now + 8000 })
  );
  expect(decideNotice(facts({ reachable: false, attempts: 40 }))).toEqual(
    NoticeDecision.Defer({ until: now + hourMs })
  );
  expect(decideNotice(facts({ reachable: false, expiresAt: now }))).toEqual(
    NoticeDecision.Drop({ outcome: "unreachable" })
  );
});

it("holds every per-kind rule in one policy record", () => {
  const digest = Sha256Digest.make("e".repeat(64));
  const connectionId = OAuthConnectionId.make("10000000-0000-4000-8000-000000000901");
  const item = NeedsReviewItemId.make("10000000-0000-4000-8000-000000000902");
  const trialEndsAt = now + 7 * dayMs;
  const expiresAt = now + 30 * dayMs;
  const independent = NoticeFreshnessDependency.Independent();

  const cases: Record<
    NoticeKind,
    Readonly<{
      notice: Notice;
      naturalKey: string;
      timing: Readonly<{ notBefore: number; expiresAt: number; retainUntil: number }>;
      message: NoticeMessage;
      daytime: boolean;
      dailyCap: Option.Option<number>;
      agentVisible: boolean;
      wantedWhile: NoticeFreshnessDependency;
    }>
  > = {
    Welcome: {
      notice: Notice.cases.Welcome.make({}),
      naturalKey: "",
      timing: { notBefore: now, expiresAt: now + dayMs, retainUntil: now + 7 * dayMs },
      message: NoticeMessage.Text({
        text: TranscriptText.make(
          "¡Listo! Ya tienes tu cuenta en Fidy. Cuéntame tus gastos como se los contarías a un amigo y yo los registro.\n\nPrueba: *almuerzo 25 mil*"
        ),
      }),
      daytime: false,
      dailyCap: Option.none(),
      agentVisible: true,
      wantedWhile: independent,
    },
    WhatsAppConnected: {
      notice: Notice.cases.WhatsAppConnected.make({}),
      naturalKey: "",
      timing: { notBefore: now, expiresAt: now + dayMs, retainUntil: now + 7 * dayMs },
      message: NoticeMessage.Text({
        text: TranscriptText.make(
          "¡Listo! Este WhatsApp ya está conectado a tu cuenta de Fidy. Escríbeme tus gastos cuando quieras, por ejemplo: *almuerzo 25 mil*"
        ),
      }),
      daytime: false,
      dailyCap: Option.none(),
      agentVisible: false,
      wantedWhile: independent,
    },
    ForwardingAddress: {
      notice: Notice.cases.ForwardingAddress.make({
        enablement: "2b0e6a8e-0d1f-4d63-8f5b-6a7c1d2e3f40",
        address: TranscriptText.make("0a1b2c@fidymail.com"),
      }),
      naturalKey: "2b0e6a8e-0d1f-4d63-8f5b-6a7c1d2e3f40",
      timing: { notBefore: now, expiresAt: now + dayMs, retainUntil: now + 7 * dayMs },
      message: NoticeMessage.Text({ text: TranscriptText.make("0a1b2c@fidymail.com") }),
      daytime: false,
      dailyCap: Option.none(),
      agentVisible: true,
      wantedWhile: independent,
    },
    ManualForwardOutcome: {
      notice: Notice.cases.ManualForwardOutcome.make({
        receipt: "6f1c2a52-6f43-4d70-9d2f-0b6e8b5d6f21",
        text: outcome,
      }),
      naturalKey: "6f1c2a52-6f43-4d70-9d2f-0b6e8b5d6f21",
      timing: { notBefore: now, expiresAt: now + dayMs, retainUntil: now + 7 * dayMs },
      message: NoticeMessage.Text({ text: outcome }),
      daytime: false,
      dailyCap: Option.none(),
      agentVisible: true,
      wantedWhile: independent,
    },
    UnsupportedSender: {
      notice: Notice.cases.UnsupportedSender.make({ digest, text: outcome }),
      naturalKey: digest,
      timing: { notBefore: now, expiresAt: now + dayMs, retainUntil: now + dayMs },
      message: NoticeMessage.Text({ text: outcome }),
      daytime: false,
      dailyCap: Option.some(3),
      agentVisible: true,
      wantedWhile: independent,
    },
    GmailForwardingVerified: {
      notice: Notice.cases.GmailForwardingVerified.make({ digest }),
      naturalKey: digest,
      timing: { notBefore: now, expiresAt: now + 7 * dayMs, retainUntil: now + 7 * dayMs },
      message: NoticeMessage.Template({ template: "GmailForwardingVerified" }),
      daytime: false,
      dailyCap: Option.some(5),
      agentVisible: true,
      wantedWhile: independent,
    },
    ProviderLinkReminder: {
      notice: Notice.cases.ProviderLinkReminder.make({ trialEndsAt }),
      naturalKey: String(trialEndsAt),
      timing: {
        notBefore: trialEndsAt - 3 * dayMs,
        expiresAt: trialEndsAt,
        retainUntil: trialEndsAt,
      },
      message: NoticeMessage.Template({ template: "ProviderLinkReminder" }),
      daytime: true,
      dailyCap: Option.none(),
      agentVisible: true,
      wantedWhile: NoticeFreshnessDependency.ProviderLink({ trialEndsAt }),
    },
    SupportedSendersChanged: {
      notice: Notice.cases.SupportedSendersChanged.make({
        revision: "senders-1a2b3c4d",
        criteria: "from:(BBVA@bbvanet.com.co)",
      }),
      naturalKey: "senders-1a2b3c4d",
      timing: { notBefore: now, expiresAt: now + 7 * dayMs, retainUntil: now + 7 * dayMs },
      message: NoticeMessage.Text({
        text: TranscriptText.make(
          "Cambiaron los remitentes compatibles con el reenvío automático. Para seguir registrando tus gastos por correo, actualiza el filtro de Gmail con los remitentes actuales."
        ),
      }),
      daytime: false,
      dailyCap: Option.none(),
      agentVisible: true,
      wantedWhile: independent,
    },
    OAuthConnectionExpiring: {
      notice: Notice.cases.OAuthConnectionExpiring.make({
        connectionId,
        expiresAt,
        reconnectPath: "https://api.fidyapp.com/mcp",
      }),
      naturalKey: connectionId,
      timing: { notBefore: expiresAt - 3 * dayMs, expiresAt, retainUntil: expiresAt },
      message: NoticeMessage.Template({ template: "OAuthConnectionExpiring" }),
      daytime: true,
      dailyCap: Option.none(),
      agentVisible: true,
      wantedWhile: NoticeFreshnessDependency.OAuthConnection({ connectionId, expiresAt }),
    },
    TrialPeriodEnding: {
      notice: Notice.cases.TrialPeriodEnding.make({ trialEndsAt }),
      naturalKey: String(trialEndsAt),
      timing: { notBefore: trialEndsAt - dayMs, expiresAt: trialEndsAt, retainUntil: trialEndsAt },
      message: NoticeMessage.Template({ template: "TrialPeriodEnding" }),
      daytime: true,
      dailyCap: Option.none(),
      agentVisible: true,
      wantedWhile: NoticeFreshnessDependency.TrialPeriod({ trialEndsAt }),
    },
    CaptureNeedsReview: {
      notice: Notice.cases.CaptureNeedsReview.make({ item }),
      naturalKey: item,
      timing: { notBefore: now, expiresAt: now + dayMs, retainUntil: now + 7 * dayMs },
      message: NoticeMessage.Template({ template: "CaptureNeedsReview" }),
      daytime: false,
      dailyCap: Option.none(),
      agentVisible: true,
      wantedWhile: independent,
    },
  };

  for (const [kind, entry] of Object.entries(cases)) {
    const policy = noticePolicy(entry.notice);

    expect(policy.naturalKey, kind).toBe(entry.naturalKey);
    expect(policy.timing(now), kind).toEqual(entry.timing);
    expect(policy.message, kind).toEqual(entry.message);
    expect(policy.daytime, kind).toBe(entry.daytime);
    expect(policy.dailyCap, kind).toEqual(entry.dailyCap);
    expect(policy.agentVisible, kind).toBe(entry.agentVisible);
    expect(policy.wantedWhile, kind).toEqual(entry.wantedWhile);
  }
});
