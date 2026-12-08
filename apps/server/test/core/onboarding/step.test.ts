import { expect, it } from "@effect/vitest";
import { decideOnboardingStep } from "~/core/onboarding/operations";

const facts = {
  activated: true,
  forwardingRegistered: false,
  automaticCapture: false,
  emailCaptureDeclined: false,
};

it("starts every new User at the first expense", () => {
  expect(decideOnboardingStep({ ...facts, activated: false })).toBe("first-expense");
});

it("offers email capture after Activation", () => {
  expect(decideOnboardingStep(facts)).toBe("email-capture");
});

it("stays quiet when the User declined the email offer", () => {
  expect(decideOnboardingStep({ ...facts, emailCaptureDeclined: true })).toBe("quiet");
});

it("enters email setup once forwarding is registered", () => {
  expect(decideOnboardingStep({ ...facts, forwardingRegistered: true })).toBe("email-setup");
});

it("keeps email setup until the first automatic capture even when the offer was declined", () => {
  expect(
    decideOnboardingStep({ ...facts, forwardingRegistered: true, emailCaptureDeclined: true })
  ).toBe("email-setup");
});

it("is done only after the first automatic capture", () => {
  expect(decideOnboardingStep({ ...facts, automaticCapture: true })).toBe("done");
  expect(
    decideOnboardingStep({ ...facts, forwardingRegistered: true, automaticCapture: true })
  ).toBe("done");
});
