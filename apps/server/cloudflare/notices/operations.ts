import {
  markLocalNoticesSeen as markSeen,
  readLocalNotices as readNotices,
  unreadNoticesNext as unreadNext,
} from "./internal/local-notices";
import {
  repairNoticeWarningAlarm as repairWarnings,
  stageNoticeWarnings as stageWarnings,
} from "./internal/warnings";

export const readLocalNotices: typeof readNotices = (user) => readNotices(user);

export const markLocalNoticesSeen: typeof markSeen = (user, ids) => markSeen(user, ids);

export const unreadNoticesNext: typeof unreadNext = (options) => unreadNext(options);

export const stageNoticeWarnings: typeof stageWarnings = (storage) => stageWarnings(storage);

export const repairNoticeWarningAlarm: typeof repairWarnings = (current, storage) =>
  repairWarnings(current, storage);
