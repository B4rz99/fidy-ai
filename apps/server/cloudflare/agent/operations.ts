import { foldHostedReceipt } from "./internal/local-channel-receipt";
import { findWhatsAppContact as findContact } from "./internal/whatsapp-contact";

export const reconcileLocalHostedReceipt: typeof foldHostedReceipt = (...args) =>
  foldHostedReceipt(...args);

export const findWhatsAppContact: typeof findContact = (user) => findContact(user);
