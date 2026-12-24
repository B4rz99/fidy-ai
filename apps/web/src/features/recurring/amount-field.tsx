import { type JSX, useState } from "react";
import { AmountInput } from "@/ui/components/amount-input";
import { usePlanFieldAria } from "./plan-validation";

type AmountDraftProps = Readonly<{
  field: "amount" | "actualAmount";
  initial: string;
}>;

export const AmountDraftInput = ({ field, initial }: AmountDraftProps): JSX.Element => {
  const [amount, setAmount] = useState(initial);
  const aria = usePlanFieldAria(field);

  return (
    <AmountInput
      id={`recurring-${field}`}
      name="amount"
      required
      width="full"
      value={amount}
      aria-invalid={aria["aria-invalid"] === true}
      aria-describedby={aria["aria-describedby"]}
      onValueChange={setAmount}
    />
  );
};
