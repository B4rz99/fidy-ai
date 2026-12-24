import { Option, Schema, Struct } from "effect";
import { WhatsAppLoginNumber } from "~/whatsapp/declarations";

type LoginNumber = typeof WhatsAppLoginNumber.Type;

const decodeFields = Schema.decodeUnknownOption(
  Schema.Struct(Struct.omit(WhatsAppLoginNumber.fields, ["_tag"]))
);

const buttonPattern = /^fidy-login:([0-9a-f-]{36}):([1-9][0-9])$/u;

export const loginNumberButtonId = ({
  confirmation,
  number,
}: Pick<LoginNumber, "confirmation" | "number">): string => `fidy-login:${confirmation}:${number}`;

export const readLoginNumberButton = (id: string): Option.Option<LoginNumber> =>
  Option.flatMap(Option.fromNullishOr(buttonPattern.exec(id)), ([, confirmation, number]) =>
    Option.map(decodeFields({ confirmation, number: Number(number) }), (fields) =>
      WhatsAppLoginNumber.make(fields)
    )
  );
