import type {
  Category,
  CategoryId,
  Transaction,
  TransactionTotal,
  resolveDashboardPeriod,
} from "@fidy/server/client";
import { formatMoneyWithCode } from "@fidy/server/money";
import { Array as Arr, BigDecimal, DateTime, Option, Order } from "effect";
import { categoryTone } from "../../ui/category-tone";
import { moneyShare } from "../../ui/money";
import type { SignedInUser } from "../../session/contract";
import type { FeedRow, InicioSummary, SpendingBar } from "./contract";

type AppliedPeriod = ReturnType<typeof resolveDashboardPeriod>;

type Locale = SignedInUser["locale"];

const zero = BigDecimal.make(0n, 0);

const periodLabel = (period: AppliedPeriod, locale: Locale): string => {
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

const byOutflow = Order.mapInput(
  Order.flip(BigDecimal.Order),
  ({ outflow }: CategoryOutflow) => outflow
);

const directionTotal = (
  totals: ReadonlyArray<TransactionTotal>,
  direction: TransactionTotal["direction"]
): BigDecimal.BigDecimal =>
  totals
    .filter((total) => total.direction === direction)
    .reduce((sum, total) => BigDecimal.sum(sum, total.sum.amount), zero);

export const presentSummary = ({
  totals,
  categories,
  period,
  locale,
}: Readonly<{
  totals: ReadonlyArray<TransactionTotal>;
  categories: ReadonlyArray<Category>;
  period: AppliedPeriod;
  locale: Locale;
}>): InicioSummary => {
  const known = new Map<CategoryId, Category>(
    categories.map((category) => [category.id, category])
  );

  const currencies = Arr.sort(Arr.dedupe(totals.map((total) => total.sum.currency)), Order.String);

  return {
    period: periodLabel(period, locale),
    currencies: currencies.map((currency) => {
      const inCurrency = totals.filter((total) => total.sum.currency === currency);

      const bars = Arr.sort(
        inCurrency.flatMap((total) =>
          Option.match(Option.fromUndefinedOr(known.get(total.categoryId)), {
            onNone: () => [],
            onSome: (category) =>
              total.direction === "outflow" && BigDecimal.isPositive(total.sum.amount)
                ? [{ category, outflow: total.sum.amount }]
                : [],
          })
        ),
        byOutflow
      );

      const largest = bars[0]?.outflow ?? zero;

      return {
        currency,
        spent: formatMoneyWithCode({
          money: { currency, amount: directionTotal(inCurrency, "outflow") },
          locale,
        }),
        inflow: formatMoneyWithCode({
          money: { currency, amount: directionTotal(inCurrency, "inflow") },
          locale,
        }),
        bars: bars.map(({ category, outflow }) => ({
          category,
          tone: categoryTone(category.id),
          amount: formatMoneyWithCode({ money: { amount: outflow, currency }, locale }),
          share: moneyShare({ part: outflow, whole: largest }),
        })),
      };
    }),
  };
};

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
