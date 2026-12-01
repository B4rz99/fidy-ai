import { Option, Schema } from "effect";
import { type CanonicalInput, Currency } from "@/transport/client";
import { isCanonicalInput } from "@/transport/canonical-input";
import { parseMoneyInput } from "@/transport/money-input";
import type { BudgetEdit } from "./model";

export type ValidWrite =
  | Readonly<{ type: "delete"; input: CanonicalInput<"budgets.deleteBudget"> }>
  | Readonly<{ type: "create"; input: CanonicalInput<"budgets.createBudget"> }>
  | Readonly<{ type: "update"; input: CanonicalInput<"budgets.updateBudget"> }>;

export const validatedWrite = ({
  edit,
  month,
}: Readonly<{ edit: BudgetEdit; month: string }>): Option.Option<ValidWrite> => {
  const currency = Schema.decodeUnknownOption(Currency)(edit.currency);

  if (Option.isNone(currency)) return Option.none();

  const cap = parseMoneyInput({
    text: edit.amount,
    currency:
      Option.isSome(edit.groupCurrency) && Option.isSome(edit.target.budget)
        ? edit.target.budget.value.cap.currency
        : currency.value,
  });

  if (Option.isNone(cap)) return Option.none();

  const payload = {
    categoryId: edit.target.category.id,
    cap: cap.value,
    month,
    groupName: edit.groupName,
    ...Option.match(edit.groupCurrency, {
      onNone: () => ({}),
      onSome: () => ({ groupCurrency: currency.value }),
    }),
    ...Option.match(edit.target.groupCategoryIds, {
      onNone: () => ({}),
      onSome: (groupCategoryIds) => ({ groupCategoryIds }),
    }),
  };

  if (Option.isSome(edit.target.budget)) {
    const input: CanonicalInput<"budgets.updateBudget"> = {
      params: { id: edit.target.budget.value.id },
      payload,
    };

    return isCanonicalInput("budgets.updateBudget", input)
      ? Option.some({ type: "update", input })
      : Option.none();
  }

  const input: CanonicalInput<"budgets.createBudget"> = { payload };

  return isCanonicalInput("budgets.createBudget", input)
    ? Option.some({ type: "create", input })
    : Option.none();
};
