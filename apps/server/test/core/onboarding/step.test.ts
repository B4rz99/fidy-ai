import { expect, it } from "@effect/vitest";
import { decideOnboardingStep } from "~/core/onboarding/operations";

it("starts every new User at the first expense", () => {
  expect(
    decideOnboardingStep({
      activated: false,
      forwardingEnabled: false,
      emailCaptureDeclined: false,
    })
  ).toBe("first-expense");
});

it("offers email capture after Activation", () => {
  expect(
    decideOnboardingStep({ activated: true, forwardingEnabled: false, emailCaptureDeclined: false })
  ).toBe("email-capture");
});

it("stays quiet when the User declined the email offer", () => {
  expect(
    decideOnboardingStep({ activated: true, forwardingEnabled: false, emailCaptureDeclined: true })
  ).toBe("quiet");
});

it("is done once forwarding is enabled", () => {
  expect(
    decideOnboardingStep({ activated: true, forwardingEnabled: true, emailCaptureDeclined: false })
  ).toBe("done");
});
