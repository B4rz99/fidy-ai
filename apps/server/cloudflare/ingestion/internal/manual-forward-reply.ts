import { Option, Predicate } from "effect";
import { TranscriptText } from "../../../src/core/agent/contract";
import {
  formatWhatsAppCategory,
  formatWhatsAppMoney,
} from "../../../src/shell/channels/whatsapp/operations";
import type { EmailDecision } from "./forwarded-email-processing";

const gmailGuide = "https://docs.fidyapp.com/correo/gmail";

const reviewReply = TranscriptText.make(
  "Recibí tu correo, pero no pude leerlo con seguridad, así que lo dejé pendiente de revisión. Escríbeme «¿Qué tengo por revisar?» y lo completamos aquí."
);

export const manualForwardReply = (outcome: EmailDecision["outcome"]): TranscriptText => {
  if (Predicate.isTagged(outcome, "NeedsReview")) return reviewReply;
  const { extraction, categoryId } = outcome;

  const counterparty = Option.match(extraction.counterparty, {
    onNone: () => "",
    onSome: (name) => " en " + name,
  });

  const category = Option.match(formatWhatsAppCategory(categoryId), {
    onNone: () => "",
    onSome: (label) => ` (${label})`,
  });

  return TranscriptText.make(
    `Registré ${formatWhatsAppMoney(extraction.money)}${counterparty}${category}. ` +
      `Para que los próximos correos de tu banco se registren solos, configura el reenvío automático en Gmail desde un computador con esta guía: ${gmailGuide}`
  );
};
