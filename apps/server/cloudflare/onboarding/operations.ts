import { Effect } from "effect";
import type { CallerInbound } from "./contract";
import { admitDirectoryCaller as admitCaller } from "./internal/caller-directory";

export {
  recordActivation,
  amendOnboardingAnswer,
  recordEmailOfferDelivered,
  onboardingWake,
  isLinkReminderWanted,
  onboardingStanding,
} from "./internal/progress";

export {
  registerWebUser,
  registerWhatsAppUser,
  isCurrentSignup,
  isSignupRecorded,
} from "./internal/registration";

export { recordCallerReply } from "./internal/caller-directory";

export {
  registerConnectCode,
  reserveConnection as reserveWhatsAppConnection,
  settleConnection as settleWhatsAppConnection,
  restoreConnection as restoreWhatsAppConnection,
  retryPinnedSignups,
  drainCallerExpiry,
  forgetCallers,
} from "./internal/connection-directory";

export {
  ownsWhatsAppConnectionPath,
  issueConnectCode,
  connectionStanding,
  decideConnection,
  recordConnectionSetback,
  offerWhatsAppConnection,
} from "./internal/connection";

export const admitDirectoryCaller = Effect.fn("admitDirectoryCaller")(function* (
  inbound: CallerInbound,
  users: Pick<DurableObjectNamespace, "getByName">
) {
  return yield* admitCaller(inbound, users);
});
