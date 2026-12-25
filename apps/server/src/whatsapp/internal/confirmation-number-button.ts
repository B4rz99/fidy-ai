import { Option, Schema, Struct } from "effect";
import { WhatsAppConfirmationNumberTap } from "~/whatsapp/declarations";

type ConfirmationNumberTap = typeof WhatsAppConfirmationNumberTap.Type;

const decodeFields = Schema.decodeUnknownOption(
  Schema.Struct(Struct.omit(WhatsAppConfirmationNumberTap.fields, ["_tag"]))
);

const buttonPattern = /^fidy-login:([0-9a-f-]{36}):([1-9][0-9])$/u;

export const confirmationNumberButtonId = ({
  confirmation,
  number,
}: Pick<ConfirmationNumberTap, "confirmation" | "number">): string =>
  `fidy-login:${confirmation}:${number}`;

export const readConfirmationNumberButton = (id: string): Option.Option<ConfirmationNumberTap> =>
  Option.flatMap(Option.fromNullishOr(buttonPattern.exec(id)), ([, confirmation, number]) =>
    Option.map(decodeFields({ confirmation, number: Number(number) }), (fields) =>
      WhatsAppConfirmationNumberTap.make(fields)
    )
  );
