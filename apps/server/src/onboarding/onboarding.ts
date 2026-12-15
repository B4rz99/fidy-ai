import { Effect } from "effect";
import type { CallerInbound } from "./onboarding-contract";
import { admitDirectoryCaller as admitCaller } from "~/onboarding/internal/caller-directory";

export {
  recordActivation,
  amendOnboardingAnswer,
  recordEmailOfferDelivered,
  onboardingWake,
  onboardingStanding,
} from "~/onboarding/internal/progress";

export {
  registerWebUser,
  registerWhatsAppUser,
  isCurrentSignup,
  isSignupRecorded,
} from "~/onboarding/internal/registration";

export { recordCallerReply } from "~/onboarding/internal/caller-directory";

export { readLocalOnboarding } from "~/onboarding/internal/step";

export {
  registerConnectCode,
  reserveConnection as reserveWhatsAppConnection,
  settleConnection as settleWhatsAppConnection,
  restoreConnection as restoreWhatsAppConnection,
  retryPinnedSignups,
  drainCallerExpiry,
  forgetCallers,
} from "~/onboarding/internal/connection-directory";

export {
  ownsWhatsAppConnectionPath,
  issueConnectCode,
  connectionStanding,
  decideConnection,
  recordConnectionSetback,
  offerWhatsAppConnection,
} from "~/onboarding/internal/connection";

export const admitDirectoryCaller = Effect.fn("admitDirectoryCaller")(function* (
  inbound: CallerInbound,
  users: Pick<DurableObjectNamespace, "getByName">
) {
  return yield* admitCaller(inbound, users);
});
