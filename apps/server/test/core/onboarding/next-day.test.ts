import { expect, it } from "@effect/vitest";
import { Option } from "effect";
import { IanaTimeZone } from "~/core/_shared/context";
import { type NextDayFacts, NextDayStep } from "~/core/onboarding/contract";
import { decideNextDay } from "~/core/onboarding/operations";

const hourMs = 3_600_000;

const dayMs = 24 * hourMs;

const afternoon = Date.parse("2026-03-11T20:00:00Z");

const facts = (overrides: Partial<NextDayFacts> = {}): NextDayFacts => ({
  now: afternoon,
  due: afternoon - hourMs,
  automaticForwarding: false,
  whatsAppIdentity: true,
  unansweredSince: Option.none(),
  timeZone: IanaTimeZone.make("America/Bogota"),
  window: { status: "ready" },
  ...overrides,
});

it("offers the daily reminder once due inside the delivery window when no Automatic forwarding is active", () => {
  expect(decideNextDay(facts())).toEqual(NextDayStep.Offer({ kind: "manual-entry-reminder" }));
});

it("offers the weekly summary instead when Automatic forwarding is active", () => {
  expect(decideNextDay(facts({ automaticForwarding: true }))).toEqual(
    NextDayStep.Offer({ kind: "weekly-summary" })
  );
});

it("sleeps until the offer is due", () => {
  expect(decideNextDay(facts({ due: afternoon + hourMs }))).toEqual(
    NextDayStep.Sleep({ until: afternoon + hourMs })
  );
});

it("waits for the delivery window the shell computed when due at night", () => {
  const night = Date.parse("2026-03-12T04:00:00Z");
  const nextMorning = Date.parse("2026-03-12T14:00:00Z");

  expect(
    decideNextDay(
      facts({
        now: night,
        due: night - hourMs,
        window: { status: "deferred", until: nextMorning },
      })
    )
  ).toEqual(NextDayStep.Sleep({ until: nextMorning }));
});

it("waits a day after another disclosure the User has not answered", () => {
  const since = afternoon - 2 * hourMs;

  expect(decideNextDay(facts({ unansweredSince: Option.some(since) }))).toEqual(
    NextDayStep.Sleep({ until: since + dayMs })
  );
});

it("drops the offer when the User has no WhatsAppIdentity", () => {
  expect(decideNextDay(facts({ whatsAppIdentity: false }))).toEqual(NextDayStep.Drop());
});
