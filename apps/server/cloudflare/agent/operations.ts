import { foldHostedReceipt } from "./internal/local-channel-receipt";
import { replaceProposedAnswer } from "./internal/local-answer";
import { findWhatsAppContact as findContact } from "./internal/whatsapp-contact";

export const reconcileLocalHostedReceipt: typeof foldHostedReceipt = (...args) =>
  foldHostedReceipt(...args);

export const replaceLocalProposedAnswer: typeof replaceProposedAnswer = (...args) =>
  replaceProposedAnswer(...args);

export const findWhatsAppContact: typeof findContact = (user) => findContact(user);
