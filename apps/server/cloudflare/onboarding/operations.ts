import { Effect } from "effect";
import type { CallerInbound } from "./contract";
import {
  admitDirectoryCaller as admitCaller,
  recordCallerReply as recordReply,
} from "./internal/caller-directory";
import {
  drainCallerExpiry as drainExpiry,
  forgetCallers as forget,
  registerConnectCode as registerCode,
  reserveConnection as reserve,
  restoreConnection as restore,
  retryPinnedSignups as retryPinned,
  settleConnection as settle,
} from "./internal/connection-directory";
import {
  decideConnection as decide,
  issueConnectCode as issueCode,
  offerWhatsAppConnection as offerConnection,
  ownsWhatsAppConnectionPath as ownsConnectionPath,
  recordConnectionSetback as recordSetback,
  connectionStanding as standing,
} from "./internal/connection";
import {
  isCurrentSignup as currentSignup,
  isSignupRecorded as recordedSignup,
  registerWebUser as registerWeb,
  registerWhatsAppUser as registerWhatsApp,
} from "./internal/registration";
import { readLocalOnboarding as onboardingStep } from "./internal/step";
import {
  recordActivation as activation,
  amendOnboardingAnswer as amendAnswer,
  isLinkReminderWanted as linkReminderWanted,
  recordEmailOfferDelivered as recordEmailOffer,
  onboardingStanding as standingOf,
  onboardingWake as wake,
} from "./internal/progress";

export const recordActivation: typeof activation = (...args) => activation(...args);

export const amendOnboardingAnswer: typeof amendAnswer = (input) => amendAnswer(input);

export const recordEmailOfferDelivered: typeof recordEmailOffer = (input) =>
  recordEmailOffer(input);

export const onboardingWake: typeof wake = (...args) => wake(...args);

export const isLinkReminderWanted: typeof linkReminderWanted = (...args) =>
  linkReminderWanted(...args);

export const registerWebUser: typeof registerWeb = (...args) => registerWeb(...args);

export const registerWhatsAppUser: typeof registerWhatsApp = (...args) => registerWhatsApp(...args);

export const isCurrentSignup: typeof currentSignup = (reservation) => currentSignup(reservation);

export const isSignupRecorded: typeof recordedSignup = (reservation) => recordedSignup(reservation);

export const admitDirectoryCaller = Effect.fn("admitDirectoryCaller")(function* (
  inbound: CallerInbound,
  users: Pick<DurableObjectNamespace, "getByName">
) {
  return yield* admitCaller(inbound, users);
});

export const recordCallerReply: typeof recordReply = (request) => recordReply(request);

export const registerConnectCode: typeof registerCode = (request) => registerCode(request);

export const reserveWhatsAppConnection: typeof reserve = (request) => reserve(request);

export const settleWhatsAppConnection: typeof settle = (request) => settle(request);

export const restoreWhatsAppConnection: typeof restore = (request) => restore(request);

export const retryPinnedSignups: typeof retryPinned = (users) => retryPinned(users);

export const drainCallerExpiry: typeof drainExpiry = (now) => drainExpiry(now);

export const forgetCallers: typeof forget = (user) => forget(user);

export const ownsWhatsAppConnectionPath: typeof ownsConnectionPath = (path) =>
  ownsConnectionPath(path);

export const issueConnectCode: typeof issueCode = (input) => issueCode(input);

export const connectionStanding: typeof standing = (input) => standing(input);

export const decideConnection: typeof decide = (input) => decide(input);

export const recordConnectionSetback: typeof recordSetback = (...args) => recordSetback(...args);

export const offerWhatsAppConnection: typeof offerConnection = (...args) =>
  offerConnection(...args);

export const onboardingStanding: typeof standingOf = (...args) => standingOf(...args);

export const readLocalOnboarding: typeof onboardingStep = (...args) => onboardingStep(...args);
