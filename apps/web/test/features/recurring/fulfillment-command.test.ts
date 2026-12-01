import { BigDecimal, Option } from "effect";
import { expect, it } from "vitest";
import { paymentCommand } from "@/features/recurring/fulfillment-command";

const paymentForm = (amount: string): FormData => {
  const form = new FormData();
  form.set("amount", amount);
  form.set("actualDate", "2026-11-30");
  form.set("settlement", "settled");

  return form;
};

const occurrence = {
  planId: "24000000-0000-4000-8000-000000000501",
  date: "2026-11-30",
  currency: "COP",
} as const;

it("records a Colombian-grouped actual amount as whole pesos", () => {
  const command = Option.getOrThrow(paymentCommand({ form: paymentForm("1.000"), occurrence }));

  expect(command.edit.kind).toBe("fulfill");
  expect(
    command.edit.kind === "fulfill" &&
      BigDecimal.equals(command.edit.fulfillment.money.amount, BigDecimal.fromStringUnsafe("1000"))
  ).toBe(true);
});

it("refuses a foreign-separator actual amount instead of recording a different value", () => {
  expect(Option.isNone(paymentCommand({ form: paymentForm("12.50"), occurrence }))).toBe(true);
});
