import {
  admitNotice as admitNoticeOwned,
  markNoticesSeen as markNoticesSeenOwned,
  readAgentNotices as readAgentNoticesOwned,
  stageNotice as stageNoticeOwned,
} from "./internal/notice-staging";
import { forwardingAddressStanding as forwardingAddressStandingOwned } from "./internal/notice-standing";
import {
  claimRegisteredSend as claimRegisteredSendOwned,
  recordRegisteredSend as recordRegisteredSendOwned,
} from "./internal/registered-send";

export const forwardingAddressStanding: typeof forwardingAddressStandingOwned = (...args) =>
  forwardingAddressStandingOwned(...args);

export const claimRegisteredSend: typeof claimRegisteredSendOwned = (...args) =>
  claimRegisteredSendOwned(...args);

export const recordRegisteredSend: typeof recordRegisteredSendOwned = (...args) =>
  recordRegisteredSendOwned(...args);

export const stageNotice: typeof stageNoticeOwned = (...args) => stageNoticeOwned(...args);

export const admitNotice: typeof admitNoticeOwned = (...args) => admitNoticeOwned(...args);

export const readAgentNotices: typeof readAgentNoticesOwned = (...args) =>
  readAgentNoticesOwned(...args);

export const markNoticesSeen: typeof markNoticesSeenOwned = (...args) =>
  markNoticesSeenOwned(...args);
