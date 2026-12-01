import {
  admitNotice as admitNoticeOwned,
  stageNotice as stageNoticeOwned,
} from "./internal/notice-staging";
import {
  claimRegisteredSend as claimRegisteredSendOwned,
  recordRegisteredSend as recordRegisteredSendOwned,
} from "./internal/registered-send";

export const claimRegisteredSend: typeof claimRegisteredSendOwned = (...args) =>
  claimRegisteredSendOwned(...args);

export const recordRegisteredSend: typeof recordRegisteredSendOwned = (...args) =>
  recordRegisteredSendOwned(...args);

export const stageNotice: typeof stageNoticeOwned = (...args) => stageNoticeOwned(...args);

export const admitNotice: typeof admitNoticeOwned = (...args) => admitNoticeOwned(...args);
