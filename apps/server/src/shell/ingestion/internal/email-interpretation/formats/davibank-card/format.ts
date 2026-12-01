import { Option } from "effect";
import { InterpretationRevision } from "~/core/interpretation-evidence/contract";
import { Currency } from "~/core/_shared/money";
import { NotificationFormatId } from "~/core/transactions/contract";
import {
  type NotificationEmailFormat,
  readClaimed,
} from "~/shell/ingestion/internal/email-interpretation/format-definition";
import {
  decodeAccountHints,
  findCounterparty,
  findField,
  makeInterpretation,
} from "~/shell/ingestion/internal/email-interpretation/format-support";

export const format: NotificationEmailFormat = {
  id: NotificationFormatId.make("davibank-card"),
  revision: InterpretationRevision.make("davibank-card-v2"),
  routingAnchors: ["davibank"],
  read: (document, context) =>
    readClaimed({
      claimed: document.text.normalized.includes("con tu tarjeta visa oro"),
      interpret: () => {
        const accountHints = decodeAccountHints({ instrumentLabel: "visa oro" });
        const amountText = findField(document, ["monto"]);
        const dateText = findField(document, ["fecha"]);
        const timeText = findField(document, ["hora"]);
        const counterparty = findCounterparty(document, ["comercio"]);

        return Option.all({ accountHints, amountText, dateText, timeText, counterparty }).pipe(
          Option.flatMap((evidence) =>
            makeInterpretation({
              ...evidence,
              counterparty: Option.some(evidence.counterparty),
              document,
              amountStyle: "comma-grouped",
              dateStyle: "slash",
              context,
              currencyDefault: {
                currency: Currency.make("COP"),
                basis: "format-cop-default-v1",
              },
            })
          )
        );
      },
    }),
};
