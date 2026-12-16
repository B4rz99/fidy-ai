import { expect, it } from "@effect/vitest";
import { BigDecimal, Schema } from "effect";
import type { Currency } from "~/kernel/money.pure";
import { CategoryId } from "~/categories/model.pure";
import type { Direction, EffectiveTransactionAggregate } from "./model.pure";
import { summarizeTransactionTotals } from "./decisions.pure";

const housing = Schema.decodeSync(CategoryId)("10000000-0000-4000-8000-000000000005");

const groceries = Schema.decodeSync(CategoryId)("10000000-0000-4000-8000-000000000003");

const aggregate = ({
  categoryId,
  direction,
  currency,
  amount,
}: Readonly<{
  categoryId: CategoryId;
  direction: Direction;
  currency: Currency;
  amount: string;
}>): EffectiveTransactionAggregate => {
  const money = { currency, amount: BigDecimal.fromStringUnsafe(amount) };

  return { categoryId, direction, sum: money, maximum: money, count: 1n };
};

type Shown = Readonly<{
  currency: Currency;
  outflow: string;
  inflow: string;
  categories: ReadonlyArray<readonly [CategoryId, number]>;
}>;

const shown = (totals: ReturnType<typeof summarizeTransactionTotals>): ReadonlyArray<Shown> =>
  totals.map(({ currency, outflow, inflow }) => ({
    currency,
    outflow: BigDecimal.format(outflow.sum.amount),
    inflow: BigDecimal.format(inflow.sum.amount),
    categories: outflow.categories.map(({ categoryId, share }) => [categoryId, share] as const),
  }));

it("totals each Currency's spend and income and orders Categories by spend with their share", () => {
  const totals = summarizeTransactionTotals([
    aggregate({ categoryId: groceries, direction: "outflow", currency: "COP", amount: "250000.5" }),
    aggregate({ categoryId: housing, direction: "outflow", currency: "COP", amount: "750000" }),
    aggregate({ categoryId: housing, direction: "inflow", currency: "COP", amount: "4800000" }),
    aggregate({ categoryId: groceries, direction: "outflow", currency: "USD", amount: "12" }),
  ]);

  expect(shown(totals)).toEqual([
    {
      currency: "COP",
      outflow: "1000000.5",
      inflow: "4800000",
      categories: [
        [housing, 750000 / 1000000.5],
        [groceries, 250000.5 / 1000000.5],
      ],
    },
    { currency: "USD", outflow: "12", inflow: "0", categories: [[groceries, 1]] },
  ]);
  expect(totals[1]?.inflow.categories).toEqual([]);
});

it("gives no share when a direction's total is not positive", () => {
  const [cop] = summarizeTransactionTotals([
    aggregate({ categoryId: housing, direction: "outflow", currency: "COP", amount: "0" }),
  ]);

  expect(cop?.outflow.categories.map(({ share }) => share)).toEqual([0]);
});

it("breaks equal-amount category totals by ascending category identity", () => {
  const [cop] = summarizeTransactionTotals([
    aggregate({ categoryId: housing, direction: "outflow", currency: "COP", amount: "50" }),
    aggregate({ categoryId: groceries, direction: "outflow", currency: "COP", amount: "50" }),
  ]);

  expect(cop?.outflow.categories.map(({ categoryId }) => categoryId)).toEqual([groceries, housing]);
});
