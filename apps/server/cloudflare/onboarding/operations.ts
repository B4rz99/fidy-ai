import {
  admitDirectoryCaller as admitCaller,
  recordCallerReply as recordReply,
} from "./internal/caller-directory";
import {
  drainCallerExpiry as drainExpiry,
  forgetCallers as forget,
  registerConnectCode as registerCode,
  reserveConnection as reserve,
  settleConnection as settle,
} from "./internal/connection-directory";
import {
  isCurrentSignup as currentSignup,
  enrolWebUser as enrolWeb,
  enrolWhatsAppUser as enrolWhatsApp,
} from "./internal/enrol";
import {
  recordActivation as activation,
  amendOnboardingAnswer as amendAnswer,
  isLinkReminderWanted as linkReminderWanted,
  repairOnboardingAlarm as repairAlarm,
} from "./internal/progress";

export const recordActivation: typeof activation = (...args) => activation(...args);

export const amendOnboardingAnswer: typeof amendAnswer = (input) => amendAnswer(input);

export const repairOnboardingAlarm: typeof repairAlarm = (...args) => repairAlarm(...args);

export const isLinkReminderWanted: typeof linkReminderWanted = (...args) =>
  linkReminderWanted(...args);

export const enrolWebUser: typeof enrolWeb = (...args) => enrolWeb(...args);

export const enrolWhatsAppUser: typeof enrolWhatsApp = (...args) => enrolWhatsApp(...args);

export const isCurrentSignup: typeof currentSignup = (reservation) => currentSignup(reservation);

export const admitDirectoryCaller: typeof admitCaller = (...args) => admitCaller(...args);

export const recordCallerReply: typeof recordReply = (request) => recordReply(request);

export const registerConnectCode: typeof registerCode = (request) => registerCode(request);

export const reserveConnection: typeof reserve = (request) => reserve(request);

export const settleConnection: typeof settle = (request) => settle(request);

export const drainCallerExpiry: typeof drainExpiry = (now) => drainExpiry(now);

export const forgetCallers: typeof forget = (user) => forget(user);
