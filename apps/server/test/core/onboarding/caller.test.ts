import { expect, it } from "@effect/vitest";
import { Option } from "effect";
import {
  CallerContent,
  type CallerMessage,
  CallerState,
  CallerStep,
  ConnectCodeLookup,
  ExchangePurpose,
} from "~/core/onboarding/contract";
import { PendingConsentExchangeId, Sha256Digest } from "~/core/consent/contract";
import { WhatsAppProviderMessageId } from "~/core/provider-evidence/contract";
import { decideCaller } from "~/core/onboarding/operations";
import { UserId, WhatsAppBusinessPhoneNumberId } from "~/core/identity/contract";

const now = Date.parse("2026-03-10T15:00:00Z");

const endpoint = WhatsAppBusinessPhoneNumberId.make("123456789012345");

const message = (overrides: Partial<CallerMessage> = {}): CallerMessage => ({
  content: CallerContent.Text(),
  replyTo: Option.none(),
  endpoint,
  occurredAt: now,
  ...overrides,
});

const context = { now, revision: "whatsapp-signup-2026-11-30" };

const decide = (
  state: CallerState,
  arriving: CallerMessage,
  at: Readonly<{ now: number; revision: string }>
): CallerStep => decideCaller({ state, message: arriving, ...at });

it.each([
  ["text", CallerContent.Text()],
  ["an «Acepto» with no invitation", CallerContent.Accept()],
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

const live = CallerContent.Connect({ lookup: ConnectCodeLookup.Live({ user: other, code }) });

it("refuses a known caller's connection code instead of moving their WhatsApp to another User", () => {
  expect(decide(CallerState.Member({ user }), message({ content: live }), context)).toEqual(
    CallerStep.Refuse({ reply: "already_connected" })
  );
});

const exchange = PendingConsentExchangeId.make("3b2a1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d");

const outbound = WhatsAppProviderMessageId.make("wamid.invitation");

const invited = (overrides: Partial<Parameters<typeof CallerState.Invited>[0]> = {}): CallerState =>
  CallerState.Invited({
    exchange,
    purpose: ExchangePurpose.Signup(),
    revision: context.revision,
    endpoint,
    expiresAt: now + 3_600_000,
    invitation: Option.some({ outbound, sentAt: now - 60_000 }),
    ...overrides,
  });

const acepto = message({ content: CallerContent.Accept(), replyTo: Option.some(outbound) });

it("accepts an «Acepto» that replies to the caller's delivered invitation from its endpoint", () => {
  expect(decide(invited(), acepto, context)).toEqual(
    CallerStep.Accept({ exchange, purpose: ExchangePurpose.Signup() })
  );
});

it.each([
  ["the disclosure revision changed", invited({ revision: "whatsapp-signup-2026-01-01" })],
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
  ["closes the live exchange", invited(), Option.some(exchange)],
  ["opens nothing for an unknown caller", CallerState.Stranger(), Option.none()],
])("acknowledges a typed refusal and %s", (_, state, close) => {
  expect(decide(state, message({ content: CallerContent.Decline() }), context)).toEqual(
    CallerStep.Decline({ close })
  );
});

it.each([
  ["an unknown caller", CallerState.Stranger()],
  ["a caller with a live signup invitation", invited()],
])(
  "answers a live connection code from %s with an invitation bound to the code's User",
  (_, state) => {
    expect(decide(state, message({ content: live }), context)).toEqual(
      CallerStep.Invite({
        purpose: ExchangePurpose.Connect({ user: other, code }),
        reuse: Option.none(),
      })
    );
  }
);

it("refuses an unknown, expired or used connection code", () => {
  const unusable = CallerContent.Connect({ lookup: ConnectCodeLookup.Unusable() });

  expect(decide(CallerState.Stranger(), message({ content: unusable }), context)).toEqual(
    CallerStep.Refuse({ reply: "code_refused" })
  );
});

it("asks a caller who accepted a connection to confirm it on the web until it expires", () => {
  const confirming = CallerState.Confirming({ user: other, expiresAt: now + 60_000 });

  expect(decide(confirming, message(), context)).toEqual(CallerStep.AwaitConfirmation());
  expect(decide(confirming, message(), { ...context, now: now + 60_000 })).toEqual(
    CallerStep.Invite({ purpose: ExchangePurpose.Signup(), reuse: Option.none() })
  );
});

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
