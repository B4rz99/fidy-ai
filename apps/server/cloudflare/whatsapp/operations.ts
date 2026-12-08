import {
  whatsappNoticeReach as noticeReach,
  sendWhatsAppOnce as sendOnce,
} from "./internal/notice-channel";
import {
  claimRegisteredSend as claimRegisteredSendOwned,
  recordRegisteredSend as recordRegisteredSendOwned,
} from "./internal/registered-send";

export const whatsappNoticeReach: typeof noticeReach = (...args) => noticeReach(...args);

export const sendWhatsAppOnce: typeof sendOnce = (...args) => sendOnce(...args);

export const claimRegisteredSend: typeof claimRegisteredSendOwned = (...args) =>
  claimRegisteredSendOwned(...args);

export const recordRegisteredSend: typeof recordRegisteredSendOwned = (...args) =>
  recordRegisteredSendOwned(...args);
