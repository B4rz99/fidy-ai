import { Schema } from "effect";
import { expect, it } from "vitest";
import { RecurringPlanInput } from "@/transport/client";
import { planDraft, planFields } from "@/features/recurring/plan-fields";
import { findPlanProblems } from "@/features/recurring/plan-validation";

const planForm = (fields: Readonly<Record<string, string>>): FormData => {
  const form = new FormData();

  const defaults = {
    name: "Arriendo",
    kind: "expense",
    currency: "COP",
    amountMode: "fixed",
    frequency: "monthly",
    firstDate: "2026-11-30",
  };

  Object.entries({ ...defaults, ...fields }).forEach(([key, value]) => form.set(key, value));

  return form;
};

const timeZone = Schema.decodeSync(RecurringPlanInput.fields.timeZone)("America/Bogota");

it("submits a Colombian-grouped plan amount as whole pesos", () => {
  const fields = planFields({ form: planForm({ amount: "1.000" }), timeZone });

  expect(fields["money"]).toEqual({ amount: "1000", currency: "COP" });
});

it("explains a foreign-separator plan amount at the field instead of submitting it", () => {
  const form = planForm({ amount: "12.50" });

  expect(findPlanProblems(planDraft(form))).toEqual([
    expect.objectContaining({
      field: "amount",
      message: "Usa punto para miles y coma para decimales. Por ejemplo: 12.500,50.",
    }),
  ]);
  expect(planFields({ form, timeZone })["money"]).toBeUndefined();
});
