import { Option, Schema } from "effect";
import { type JSX, useState } from "react";
import { Currency } from "@/transport/client";
import { moneyInputHint } from "@/transport/money-input";
import { AmountInput } from "@/ui/components/amount-input";
import { planProblemId, usePlanFieldProblem } from "./plan-validation";

type AmountDraftProps = Readonly<{
  field: "amount" | "actualAmount";
  currency: string;
  initial: string;
}>;

export const AmountDraftInput = ({ field, currency, initial }: AmountDraftProps): JSX.Element => {
  const [amount, setAmount] = useState(initial);
  const problem = usePlanFieldProblem(field);
  const hintId = `recurring-${field}-help`;

  return (
    <>
      <AmountInput
        id={`recurring-${field}`}
        name="amount"
        required
        width="full"
        value={amount}
        aria-invalid={Option.isSome(problem)}
        aria-describedby={Option.isSome(problem) ? planProblemId(field) : hintId}
        onValueChange={setAmount}
      />
      {Option.isNone(problem) ? (
        <p id={hintId} className="text-sm text-muted-foreground">
          {amountHint(currency)}
        </p>
      ) : null}
    </>
  );
};

const amountHint = (currency: string): string =>
  Option.match(Schema.decodeUnknownOption(Currency)(currency), {
    onNone: () => "Selecciona una moneda para validar el importe.",
    onSome: moneyInputHint,
  });
