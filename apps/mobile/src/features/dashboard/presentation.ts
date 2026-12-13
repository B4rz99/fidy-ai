import type {
  Category,
  CategoryId,
  DashboardView,
  DashboardWidgetView,
  Transaction,
} from "@fidy/server/client";
import { formatMoneyWithCode } from "@fidy/server/money";
import { Array as Arr, BigDecimal, DateTime, Option } from "effect";
import { categoryTone } from "../../ui/category-tone";
import { moneyShare } from "../../ui/money";
import type { SignedInUser } from "../../session/contract";
import type { FeedRow, InicioSummary, SpendingBar } from "./contract";

type Context = DashboardView["context"];

type ResultOf<Type extends DashboardWidgetView["widget"]["type"]> = Extract<
  DashboardWidgetView,
  { readonly widget: { readonly type: Type } }
>["result"];

export type SpendingResult = ResultOf<"spending-chart">;

export type TotalsResult = ResultOf<"custom-metric">;

const zero = BigDecimal.make(0n, 0);

const periodLabel = (
  period: SpendingResult["appliedPeriod"],
  locale: Context["locale"]
): string => {
  const month = period.requested === "this-month" || period.requested === "last-month";

  const format = new Intl.DateTimeFormat(
    locale,
    month
      ? { month: "long", year: "numeric", timeZone: period.timeZone }
      : { day: "numeric", month: "short", year: "numeric", timeZone: period.timeZone }
  );

  const start = format.format(DateTime.toEpochMillis(period.from));

  return month
    ? start
    : `${start} – ${format.format(DateTime.toEpochMillis(period.toExclusive) - 1)}`;
};

type CategoryOutflow = Readonly<{
  category: SpendingBar["category"];
  outflow: BigDecimal.BigDecimal;
}>;

const categorySpending = (
  spending: SpendingResult,
  currency: string
): ReadonlyArray<CategoryOutflow> =>
  spending.buckets
    .flatMap((bucket) => {
      const outflow =
        bucket.moneyGroups.find((group) => group.currency === currency)?.outflow.amount ?? zero;

      return bucket.key.kind === "category" && BigDecimal.isPositive(outflow)
        ? [{ category: bucket.key.category, outflow }]
        : [];
    })
    .sort((left, right) => BigDecimal.Order(right.outflow, left.outflow));

export const presentSummary = ({
  spending,
  totals,
  locale,
}: Readonly<{
  spending: SpendingResult;
  totals: TotalsResult;
  locale: Context["locale"];
}>): InicioSummary => ({
  period: periodLabel(spending.appliedPeriod, locale),
  currencies: totals.moneyGroups.map((group) => {
    const bars = categorySpending(spending, group.currency);
    const largest = bars[0]?.outflow ?? zero;

    return {
      currency: group.currency,
      spent: formatMoneyWithCode({ money: group.outflow, locale }),
      inflow: formatMoneyWithCode({ money: group.inflow, locale }),
      bars: bars.map(({ category, outflow }) => ({
        category,
        tone: categoryTone(category.id),
        amount: formatMoneyWithCode({
          money: { amount: outflow, currency: group.currency },
          locale,
        }),
        share: moneyShare({ part: outflow, whole: largest }),
      })),
    };
  }),
});

const uncategorized = "Sin categoría";

export const presentFeedRows = ({
  transactions,
  categories,
  user,
}: Readonly<{
  transactions: ReadonlyArray<Transaction>;
  categories: ReadonlyArray<Category>;
  user: SignedInUser;
}>): ReadonlyArray<FeedRow> => {
  const labels = new Map<CategoryId, string>(
    categories.map((category) => [category.id, category.label])
  );

  const day = new Intl.DateTimeFormat(user.locale, {
    day: "numeric",
    month: "short",
    timeZone: user.timeZone,
  });

  return transactions.map((transaction) => {
    const categoryLabel = labels.get(transaction.categoryId) ?? uncategorized;

    return {
      id: transaction.id,
      counterparty: Option.getOrElse(transaction.counterparty, () => categoryLabel),
      categoryId: transaction.categoryId,
      categoryLabel,
      tone: categoryTone(transaction.categoryId),
      amount: formatMoneyWithCode({ money: transaction.money, locale: user.locale }),
      direction: transaction.direction,
      day: day.format(DateTime.toEpochMillis(transaction.occurredAt)),
    };
  });
};

export type FeedDay = Readonly<{ day: string; rows: ReadonlyArray<FeedRow> }>;

export const feedDays = (rows: ReadonlyArray<FeedRow>): ReadonlyArray<FeedDay> =>
  Arr.isReadonlyArrayNonEmpty(rows)
    ? Arr.groupWith(rows, (left, right) => left.day === right.day).map((group) => ({
        day: group[0].day,
        rows: group,
      }))
    : [];
