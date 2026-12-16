import { expect, it } from "@effect/vitest";
import { Option } from "effect";
import {
  CallerContent,
  type CallerMessage,
  CallerState,
  CallerStep,
  ConnectCodeLookup,
  ExchangePurpose,
} from "./model.pure";
import { DisclosureRevision, PendingConsentExchangeId, Sha256Digest } from "~/consent/model.pure";
import { WhatsAppProviderMessageId } from "~/provider-evidence/model.pure";
import { decideCaller } from "./decisions.pure";
import { UserId, WhatsAppBusinessPhoneNumberId } from "~/identity/model.pure";

const now = Date.parse("2026-03-10T15:00:00Z");

const endpoint = WhatsAppBusinessPhoneNumberId.make("123456789012345");

const message = (overrides: Partial<CallerMessage> = {}): CallerMessage => ({
  content: CallerContent.Text(),
  replyTo: Option.none(),
  endpoint,
  occurredAt: now,
  followsDisclosure: false,
  ...overrides,
});

const revisions = {
  signup: DisclosureRevision.make("whatsapp-signup-2026-11-30"),
  connect: DisclosureRevision.make("whatsapp-connect-2026-12-01"),
};

const context = { now, revisions };

const decide = (state: CallerState, arriving: CallerMessage, at: typeof context): CallerStep =>
  decideCaller({ state, message: arriving, ...at });

it.each([
  ["text", CallerContent.Text()],
  ["an «Acepto» with no invitation", CallerContent.Accept()],
  ["a typed refusal", CallerContent.Decline()],
  ["a sticker, video, location, contact card or reaction", CallerContent.Other()],
])("invites an unknown caller whose first message is %s to sign up", (_, content) => {
  expect(decide(CallerState.Stranger(), message({ content }), context)).toEqual(
    CallerStep.Invite({ purpose: ExchangePurpose.Signup(), reuse: Option.none() })
  );
});

const user = UserId.make("1f0c1b6e-8c1f-4d7a-9c1e-2b9f2f6a7c10");

it("routes a known caller's message to their User", () => {
  expect(decide(CallerState.Member({ user }), message(), context)).toEqual(
    CallerStep.Route({ user })
  );
});

const other = UserId.make("7a3c2d1e-5b4f-4a6e-8d9c-0e1f2a3b4c5d");

const code = Sha256Digest.make("a".repeat(64));

const codeExpiresAt = now + 600_000;

const live = CallerContent.Connect({
  lookup: ConnectCodeLookup.Live({ user: other, code, expiresAt: codeExpiresAt }),
});

const connection = ExchangePurpose.Connect({ user: other, code, expiresAt: codeExpiresAt });

it("refuses a known caller's connection code instead of moving their WhatsApp to another User", () => {
  expect(decide(CallerState.Member({ user }), message({ content: live }), context)).toEqual(
    CallerStep.Refuse({
      reply: "already_connected",
      connection: Option.some({ user: other, code }),
      close: Option.none(),
    })
  );
});

const exchange = PendingConsentExchangeId.make("3b2a1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d");

const outbound = WhatsAppProviderMessageId.make("wamid.invitation");

const invited = (overrides: Partial<Parameters<typeof CallerState.Invited>[0]> = {}): CallerState =>
  CallerState.Invited({
    exchange,
    purpose: ExchangePurpose.Signup(),
    revision: revisions.signup,
    endpoint,
    expiresAt: now + 3_600_000,
    invitation: Option.some({ outbound, sentAt: now - 60_000 }),
    ...overrides,
  });

const acepto = message({
  content: CallerContent.Accept(),
  replyTo: Option.some(outbound),
  followsDisclosure: true,
});

it("accepts an «Acepto» that replies to the caller's delivered invitation from its endpoint", () => {
  expect(decide(invited(), acepto, context)).toEqual(
    CallerStep.Accept({ exchange, purpose: ExchangePurpose.Signup() })
  );
});

it("accepts an «Acepto» on a live connection invitation that showed the connection disclosure", () => {
  const invitation = invited({ purpose: connection, revision: revisions.connect });

  expect(decide(invitation, acepto, context)).toEqual(
    CallerStep.Accept({ exchange, purpose: connection })
  );
});

it.each([
  [
    "the disclosure revision changed",
    invited({ revision: DisclosureRevision.make("whatsapp-signup-2026-01-01") }),
  ],
  ["the exchange expired", invited({ expiresAt: now })],
])("answers an «Acepto» with a fresh invitation instead of accepting it when %s", (_, stale) => {
  expect(decide(stale, acepto, context)).toEqual(
    CallerStep.Invite({ purpose: ExchangePurpose.Signup(), reuse: Option.none() })
  );
});

it.each([
  ["from another endpoint", message({ endpoint: WhatsAppBusinessPhoneNumberId.make("999999999") })],
  ["dated before the invitation was sent", message({ occurredAt: now - 120_000 })],
])("refuses an «Acepto» %s", (_, sent) => {
  const bound = { ...sent, content: acepto.content, replyTo: acepto.replyTo };

  expect(decide(invited(), bound, context)).toEqual(CallerStep.Conflict());
});

it.each([
  ["replies to another message", Option.some(WhatsAppProviderMessageId.make("wamid.forged"))],
  ["replies to nothing", Option.none()],
])("resends the live invitation instead of accepting an «Acepto» that %s", (_, replyTo) => {
  expect(decide(invited(), { ...acepto, replyTo }, context)).toEqual(
    CallerStep.Invite({ purpose: ExchangePurpose.Signup(), reuse: Option.some(exchange) })
  );
});

it("resends the live invitation for each new message before acceptance", () => {
  expect(decide(invited(), message(), context)).toEqual(
    CallerStep.Invite({ purpose: ExchangePurpose.Signup(), reuse: Option.some(exchange) })
  );
});

it.each([
  ["a live signup", invited(), ExchangePurpose.Signup()],
  ["an expired signup", invited({ expiresAt: now }), ExchangePurpose.Signup()],
  ["a live connection", invited({ purpose: connection, revision: revisions.connect }), connection],
])("acknowledges a typed refusal and closes %s exchange", (_, state, purpose) => {
  expect(decide(state, message({ content: CallerContent.Decline() }), context)).toEqual(
    CallerStep.Decline({ close: exchange, purpose })
  );
});

it.each([
  ["an unknown caller", CallerState.Stranger()],
  ["a caller with a live signup invitation", invited()],
])(
  "answers a live connection code from %s with an invitation bound to the code's User",
  (_, state) => {
    expect(decide(state, message({ content: live }), context)).toEqual(
      CallerStep.Invite({ purpose: connection, reuse: Option.none() })
    );
  }
);

it.each([
  [
    "an unknown, expired or used code",
    ConnectCodeLookup.Unusable(),
    CallerStep.Refuse({ reply: "code_refused", connection: Option.none(), close: Option.none() }),
  ],
  [
    "a code from a caller whose phone number WhatsApp withheld",
    ConnectCodeLookup.Unverified({ user: other, code }),
    CallerStep.Refuse({
      reply: "phone_missing",
      connection: Option.some({ user: other, code }),
      close: Option.none(),
    }),
  ],
])("refuses %s without inviting the caller to sign up", (_, lookup, refused) => {
  const content = CallerContent.Connect({ lookup });

  expect(decide(CallerState.Stranger(), message({ content }), context)).toEqual(refused);
  expect(decide(invited({ expiresAt: now }), message({ content }), context)).toEqual(refused);
});

it("asks a caller who accepted a connection to confirm it on the web until it expires", () => {
  const confirming = CallerState.Confirming({
    user: other,
    exchange,
    expiresAt: now + 60_000,
  });

  expect(decide(confirming, message(), context)).toEqual(CallerStep.AwaitConfirmation());
  expect(decide(confirming, message(), { ...context, now: now + 60_000 })).toEqual(
    CallerStep.Refuse({
      reply: "connection_expired",
      connection: Option.none(),
      close: Option.some(exchange),
    })
  );
});

it.each([
  ["text", CallerContent.Text()],
  ["a sticker or photo", CallerContent.Other()],
  ["a typed refusal", CallerContent.Decline()],
  ["an «Acepto»", CallerContent.Accept()],
])(
  "answers %s after a connection attempt with the expiry reply and closes the exchange, never a signup invitation",
  (_, content) => {
    const stale = invited({ purpose: connection, revision: revisions.connect, expiresAt: now });

    expect(decide(stale, message({ content }), context)).toEqual(
      CallerStep.Refuse({
        reply: "connection_expired",
        connection: Option.none(),
        close: Option.some(exchange),
      })
    );
  }
);

it("invites a stale connection caller who sends a fresh valid code", () => {
  const stale = invited({ purpose: connection, revision: revisions.connect, expiresAt: now });

  expect(decide(stale, message({ content: live }), context)).toEqual(
    CallerStep.Invite({ purpose: connection, reuse: Option.none() })
  );
});

it.each([
  [
    "the code expired",
    invited({ purpose: { ...connection, expiresAt: now }, revision: revisions.connect }),
  ],
  [
    "the disclosure revision changed",
    invited({ purpose: connection, revision: DisclosureRevision.make("older") }),
  ],
  [
    "the confirmation window closed",
    CallerState.Confirming({ user: other, exchange, expiresAt: now }),
  ],
])(
  "answers an «Acepto» on a connection invitation whose %s with an expiry reply, never a signup invitation",
  (_, stale) => {
    expect(decide(stale, acepto, context)).toEqual(
      CallerStep.Refuse({
        reply: "connection_expired",
        connection: Option.none(),
        close: Option.some(exchange),
      })
    );
  }
);

it("resumes the User commit for a caller whose route is reserved", () => {
  const purpose = ExchangePurpose.Signup();

  expect(decide(CallerState.Reserved({ user, purpose }), message(), context)).toEqual(
    CallerStep.Resume({ user, purpose })
  );
});

it("ignores a caller whose User is being erased", () => {
  expect(decide(CallerState.Fenced(), message(), context)).toEqual(CallerStep.Ignore());
});

it("absorbs a known caller's «Acepto» without routing it to the agent", () => {
  expect(
    decide(CallerState.Member({ user }), message({ content: CallerContent.Accept() }), context)
  ).toEqual(CallerStep.Ignore());
});

it.each([
  [
    "unverified",
    ConnectCodeLookup.Unverified({ user: other, code }),
    Option.some({ user: other, code }),
  ],
  ["unusable", ConnectCodeLookup.Unusable(), Option.none()],
] as const)(
  "refuses a known caller's %s connection code while retaining only an existing connection reference",
  (_kind, lookup, connection) => {
    expect(
      decide(
        CallerState.Member({ user }),
        message({ content: CallerContent.Connect({ lookup }) }),
        context
      )
    ).toEqual(
      CallerStep.Refuse({
        reply: "already_connected",
        connection,
        close: Option.none(),
      })
    );
  }
);

it.each([CallerContent.Decline(), CallerContent.Other()])(
  "routes a known caller's refusal and non-text content to their User",
  (content) => {
    expect(decide(CallerState.Member({ user }), message({ content }), context)).toEqual(
      CallerStep.Route({ user })
    );
  }
);

it("resends a live invitation when the caller sends unrelated non-text content", () => {
  expect(decide(invited(), message({ content: CallerContent.Other() }), context)).toEqual(
    CallerStep.Invite({ purpose: ExchangePurpose.Signup(), reuse: Option.some(exchange) })
  );
});
