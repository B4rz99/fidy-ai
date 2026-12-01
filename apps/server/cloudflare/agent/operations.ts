import { foldHostedReceipt } from "./internal/local-channel-receipt";
import { latestWhatsAppContact as latestContact } from "./internal/whatsapp-contact";
import { sendWhatsAppNotice as sendNotice } from "./internal/whatsapp-notice";

export const reconcileLocalHostedReceipt: typeof foldHostedReceipt = (...args) =>
  foldHostedReceipt(...args);

export const latestWhatsAppContact: typeof latestContact = (user) => latestContact(user);

export const sendWhatsAppNotice: typeof sendNotice = (input) => sendNotice(input);
