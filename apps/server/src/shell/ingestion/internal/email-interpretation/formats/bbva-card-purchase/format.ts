import { Option, Schema } from "effect";
import { InterpretationRevision } from "~/core/interpretation-evidence/contract";
import { Currency } from "~/core/_shared/money";
import { Counterparty, NotificationFormatId } from "~/core/transactions/contract";
import type { EmailDocument } from "~/shell/ingestion/internal/email-interpretation/document";
import {
  type NotificationEmailFormat,
  readClaimed,
} from "~/shell/ingestion/internal/email-interpretation/format-definition";
import {
  decodeAccountHints,
  makeInterpretation,
} from "~/shell/ingestion/internal/email-interpretation/format-support";

const labels = [
  "detalles de la operación:",
  "tarjeta terminada en:",
  "fecha de la operación:",
  "establecimiento:",
  "valor:",
  "hora:",
];

const detailsPattern =
  /(?:^| )detalles de la operación: tarjeta terminada en: \*[0-9]{4} fecha de la operación: (.+?) establecimiento: (.+?) valor: (.+?) hora: (\S+)(?: |$)/iu;

const occurrences = (text: string, label: string): number =>
  ` ${text}`.split(` ${label}`).length - 1;

type Details = Readonly<{
  dateText: string;
  amountText: string;
  timeText: string;
  counterparty: Option.Option<Counterparty>;
}>;

const readDetails = (document: EmailDocument): Option.Option<Details> => {
  const { normalized: text, readable: readableText } = document.text;

  if (!text.includes("comprobante de la transacción que realizaste")) return Option.none();

  if (labels.some((label) => occurrences(text, label) !== 1)) return Option.none();
  const match = detailsPattern.exec(readableText);

  if (match === null) return Option.none();
  const [, dateText, counterpartyText, amountText, timeText] = match;

  if (
    dateText === undefined ||
    counterpartyText === undefined ||
    amountText === undefined ||
    timeText === undefined
  ) {
    throw new Error("BBVA card purchase pattern captures every field");
  }

  return Option.map(Schema.decodeOption(Counterparty)(counterpartyText), (counterparty) => ({
    dateText,
    amountText,
    timeText,
    counterparty: Option.some(counterparty),
  }));
};

export const format: NotificationEmailFormat = {
  id: NotificationFormatId.make("bbva-card-purchase"),
  revision: InterpretationRevision.make("bbva-card-purchase-v2"),
  routingAnchors: ["tarjeta terminada en"],
  read: (document, context) =>
    readClaimed({
      claimed: document.text.normalized.includes("tarjeta terminada en:"),
      interpret: () =>
        Option.all({ details: readDetails(document), accountHints: decodeAccountHints({}) }).pipe(
          Option.flatMap(({ details, accountHints }) =>
            makeInterpretation({
              ...details,
              document,
              accountHints,
              amountStyle: "comma-grouped-decimal",
              dateStyle: "dash",
              context,
              currencyDefault: {
                currency: Currency.make("COP"),
                basis: "format-cop-default-v1",
              },
            })
          )
        ),
    }),
};
