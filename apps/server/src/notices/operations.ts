import {
  deliverNotices as deliverNoticesOwned,
  repairNoticeAlarm as repairNoticeAlarmOwned,
} from "~/notices/internal/delivery";
import {
  markLocalNoticesSeen as markSeen,
  readLocalNotices as readNotices,
  unreadNoticesNext as unreadNext,
} from "~/notices/internal/local-notices";
import {
  previewNoticeAdmission as previewAdmission,
  stageNotice as stageNoticeOwned,
} from "~/notices/internal/staging";
import { forwardingAddressStanding as forwardingStanding } from "~/notices/internal/standing";

export const stageNotice: typeof stageNoticeOwned = (...args) => stageNoticeOwned(...args);

export const previewNoticeAdmission: typeof previewAdmission = (...args) =>
  previewAdmission(...args);

export const deliverNotices: typeof deliverNoticesOwned = (...args) => deliverNoticesOwned(...args);

export const repairNoticeAlarm: typeof repairNoticeAlarmOwned = (...args) =>
  repairNoticeAlarmOwned(...args);

export const readLocalNotices: typeof readNotices = (user) => readNotices(user);

export const markLocalNoticesSeen: typeof markSeen = (user, ids) => markSeen(user, ids);

export const unreadNoticesNext: typeof unreadNext = (options) => unreadNext(options);

export const forwardingAddressStanding: typeof forwardingStanding = (...args) =>
  forwardingStanding(...args);
