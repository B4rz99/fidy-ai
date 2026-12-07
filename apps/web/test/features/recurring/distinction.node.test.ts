import { Schema } from "effect";
import { expect, it } from "vitest";
import { RecurringPlanInput } from "@/transport/client";
import {
  type PlanInput,
  frequencyLabel,
  planAmountLabel,
  planDistinction,
  planLinkLabel,
  startDateLabel,
} from "@/features/recurring/model";

const input = (overrides: Readonly<Partial<typeof RecurringPlanInput.Encoded>>): PlanInput =>
  Schema.decodeUnknownSync(RecurringPlanInput)({
    name: "Internet QA",
    kind: "expense",
    currency: "COP",
    amountMode: "unknown",
    frequency: "monthly",
    firstDate: "2026-11-05",
    timeZone: "America/Bogota",
    ...overrides,
  });

it("states a fixed amount with its currency code", () => {
  const label = planAmountLabel(
    input({ amountMode: "fixed", money: { amount: "100000", currency: "COP" } })
  );

  expect(label).toContain("100.000");
  expect(label).toContain("COP");
  expect(label).not.toContain("Estimado");
});

it("marks an estimated amount inline", () => {
  const label = planAmountLabel(
    input({ amountMode: "estimated", money: { amount: "200000", currency: "COP" } })
  );

  expect(label).toContain("200.000");
  expect(label.endsWith(" · Estimado")).toBe(true);
});

it("states an unknown amount as pending", () => {
  expect(planAmountLabel(input({}))).toBe("Por confirmar");
});

it("distinguishes same-name plans by amount and frequency", () => {
  const first = planDistinction(
    input({ amountMode: "fixed", money: { amount: "100000", currency: "COP" } })
  );

  const second = planDistinction(
    input({ amountMode: "estimated", money: { amount: "200000", currency: "COP" } })
  );

  expect(first).not.toBe(second);
  expect(first.toLowerCase()).toContain("cada mes");
});

it("labels a link option with name, amount and frequency", () => {
  const label = planLinkLabel(
    input({ amountMode: "fixed", money: { amount: "100000", currency: "COP" } })
  );

  expect(label).toContain("Internet QA");
  expect(label).toContain("100.000");
  expect(label).toContain("Cada mes");
});

it("labels frequencies in Spanish", () => {
  expect(frequencyLabel(input({ frequency: "weekly" }))).toBe("Cada semana");
  expect(frequencyLabel(input({ frequency: "yearly" }))).toBe("Cada año");
});

it("compacts a start date", () => {
  expect(startDateLabel("2026-11-05")).toBe("5 nov 2026");
});
