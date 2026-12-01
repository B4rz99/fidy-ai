import { SecureRandom } from "effect/crypto";
import { Option, Predicate, Schema } from "effect";
import { type Currency, RecurringCommand } from "@/transport/client";
import { encodeMoney, parseMoneyInput } from "@/transport/money-input";

type FulfilledOccurrence = Readonly<{ planId: string; date: string; currency: Currency }>;

export const paymentCommand = ({
  form,
  occurrence: { planId, date, currency },
}: Readonly<{
  form: FormData;
  occurrence: FulfilledOccurrence;
}>): Option.Option<RecurringCommand> => {
  const transactionId = formText(form, "transactionId").trim();
  const replaces = formText(form, "replaces");

  return Option.flatMap(parseMoneyInput({ text: formText(form, "amount"), currency }), (money) =>
    Schema.decodeUnknownOption(Schema.toCodecJson(RecurringCommand))({
      expectedRevision: 0,
      edit: {
        kind: "fulfill",
        ...Option.match(Option.liftPredicate(replaces, Predicate.isTruthy), {
          onNone: () => ({}),
          onSome: (value) => ({ replaces: value }),
        }),
        fulfillment: {
          id: SecureRandom.uuidV4Unsafe(),
          planId,
          date,
          actualDate: form.get("actualDate"),
          settled: form.get("settlement") === "settled",
          money: encodeMoney(money),
          ...Option.match(Option.liftPredicate(transactionId, Predicate.isTruthy), {
            onNone: () => ({}),
            onSome: (value) => ({ transactionId: value }),
          }),
        },
      },
    })
  );
};

const formText = (form: FormData, key: string): string => {
  const entry = form.get(key);

  return Option.getOrElse(Schema.decodeUnknownOption(Schema.String)(entry), () => "");
};
