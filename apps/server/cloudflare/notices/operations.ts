import {
  readLocalNotices as readNotices,
  unreadNoticesNext as unreadNext,
} from "./internal/local-notices";

export const readLocalNotices: typeof readNotices = (user) => readNotices(user);

export const unreadNoticesNext: typeof unreadNext = (options) => unreadNext(options);
