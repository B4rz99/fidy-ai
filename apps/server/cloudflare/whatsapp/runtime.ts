import {
  deliverNotices as deliverNoticesOwned,
  hasUnsettledForwardingAddress as hasUnsettledOwned,
  repairNoticeAlarm as repairNoticeAlarmOwned,
} from "./internal/notice-delivery";
import { refuseVoice } from "./internal/voice-refusal";
import {
  nativeDeliveryRequest as nativeDeliveryRequestOwned,
  routeWhatsAppStatus as routeWhatsAppStatusOwned,
} from "./internal/native-delivery";
import { receiveIngress } from "./internal/ingress";

export const receiveWhatsAppWebhook: typeof receiveIngress = (environment) =>
  receiveIngress(environment);

export const nativeDeliveryRequest: typeof nativeDeliveryRequestOwned = (...args) =>
  nativeDeliveryRequestOwned(...args);

export const routeWhatsAppStatus: typeof routeWhatsAppStatusOwned = (...args) =>
  routeWhatsAppStatusOwned(...args);

export const nativeVoiceRefusal: typeof refuseVoice = (input) => refuseVoice(input);

export const deliverLocalNotices: typeof deliverNoticesOwned = (...args) =>
  deliverNoticesOwned(...args);

export const repairLocalNoticeAlarm: typeof repairNoticeAlarmOwned = (...args) =>
  repairNoticeAlarmOwned(...args);

export const hasUnsettledForwardingAddress: typeof hasUnsettledOwned = (...args) =>
  hasUnsettledOwned(...args);
