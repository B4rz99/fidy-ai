import { foldHostedReceipt } from "./internal/local-channel-receipt";
import { latestWhatsAppContact as latestContact } from "./internal/whatsapp-contact";

export const reconcileLocalHostedReceipt: typeof foldHostedReceipt = (...args) =>
  foldHostedReceipt(...args);

export const latestWhatsAppContact: typeof latestContact = (user) => latestContact(user);
