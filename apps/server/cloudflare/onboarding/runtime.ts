import { Effect, Result } from "effect";
import type { NativeReminderEnvironment } from "../insights/contract";
import { offerLocalProactivity } from "../insights/runtime";
import { admitWhatsAppCaller as admitCaller } from "./internal/caller-ingress";
import { advanceNextDayOffer } from "./internal/next-day";

export const admitWhatsAppCaller: typeof admitCaller = (...args) => admitCaller(...args);

export const advanceOnboarding = Effect.fn(function* (
  environment: NativeReminderEnvironment,
  storage: DurableObjectStorage
) {
  const advanced = yield* advanceNextDayOffer(
    (offer) => offerLocalProactivity(environment, offer),
    storage
  ).pipe(
    Effect.tapError((cause) =>
      Effect.logWarning({ component: "onboarding", operation: "nextDayOffer", cause })
    ),
    Effect.result
  );

  return { attempted: 1, failed: Number(Result.isFailure(advanced)) };
});
