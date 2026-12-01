import { BigDecimal, Option, Schema } from "effect";
import { expect, it } from "vitest";
import type { BudgetEdit } from "@/features/budgets/model";
import { validatedWrite } from "@/features/budgets/write-command";
import { Category } from "@/transport/client";

const category = Schema.decodeSync(Category)({
  id: "24000000-0000-4000-8000-000000000102",
  label: "Restaurantes",
});

const edit = (amount: string): BudgetEdit => ({
  target: { category, budget: Option.none(), groupCategoryIds: Option.none() },
  amount,
  currency: "COP",
  groupName: "Alimentación",
  groupCurrency: Option.none(),
});

it("saves a Colombian-grouped Budget cap as whole pesos", () => {
  const write = Option.getOrThrow(validatedWrite({ edit: edit("1.000"), month: "2026-11" }));

  expect(write.type).toBe("create");
  expect(
    write.type === "create" &&
      BigDecimal.equals(write.input.payload.cap.amount, BigDecimal.fromStringUnsafe("1000"))
  ).toBe(true);
});

it("refuses a foreign-separator Budget cap instead of saving a different value", () => {
  expect(Option.isNone(validatedWrite({ edit: edit("12.50"), month: "2026-11" }))).toBe(true);
});
