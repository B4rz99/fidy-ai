import { Option, Predicate } from "effect";
import { TranscriptText } from "../../../src/core/agent/contract";
import type { TransactionExtraction } from "../../../src/core/transactions/contract";
import {
  formatWhatsAppCategory,
  formatWhatsAppMoney,
} from "../../../src/shell/channels/whatsapp/operations";
import type { RecordedEmailOutcome } from "./forwarded-email-processing";

export const gmailForwardingGuide = "https://docs.fidyapp.com/correo/gmail";

const reviewReply = TranscriptText.make(
  "Recibí tu correo, pero no pude leerlo con seguridad, así que lo dejé pendiente de revisión. Escríbeme «¿Qué tengo por revisar?» y lo completamos aquí."
);

const echoedCounterpartyLength = 40;

const linkLike = /:\/\/|^www\.|@|[\p{L}\p{N}-]\.\p{L}{2,}/iu;

const echoableCounterparty = (name: string): Option.Option<string> => {
  const words = name
    .split(/\s+/u)
    .filter((word) => !linkLike.test(word))
    .join(" ")
    .replaceAll(/[*_~`\p{Cc}]/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();

  const echoed = words.slice(0, echoedCounterpartyLength).trim();

  return /[\p{L}\p{N}]/u.test(echoed) ? Option.some(echoed) : Option.none();
};

const echoedCounterparty = (extraction: TransactionExtraction): string =>
  Option.match(Option.flatMap(extraction.counterparty, echoableCounterparty), {
    onNone: () => "",
    onSome: (name) => " en " + name,
  });

export const manualForwardReply = (outcome: RecordedEmailOutcome): TranscriptText => {
  if (Predicate.isTagged(outcome, "NeedsReview")) return reviewReply;
  const { extraction } = outcome;
  const counterparty = echoedCounterparty(extraction);

  if (Predicate.isTagged(outcome, "Duplicate")) {
    return TranscriptText.make(
      `El gasto de ${formatWhatsAppMoney(extraction.money)}${counterparty} ya estaba registrado, así que no lo registré otra vez.`
    );
  }

  const { categoryId } = outcome;

  const category = Option.match(formatWhatsAppCategory(categoryId), {
    onNone: () => "",
    onSome: (label) => ` (${label})`,
  });

  return TranscriptText.make(
    `Registré ${formatWhatsAppMoney(extraction.money)}${counterparty}${category}. ` +
      `Para que los próximos correos de tu banco se registren solos, configura el reenvío automático en Gmail desde un computador con esta guía: ${gmailForwardingGuide}`
  );
};
