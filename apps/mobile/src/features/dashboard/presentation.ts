import type {
  AppliedDashboardPeriod,
  Category,
  CategoryId,
  CurrencyTotals,
  Transaction,
} from "@fidy/server/client";
import { formatMoneyWithCode } from "@fidy/server/money";
import { Array as Arr, DateTime, Option } from "effect";
import { categoryTone } from "../../ui/category-tone";
import type { SignedInUser } from "../../session/contract";
import type { FeedRow, InicioSummary } from "./contract";

type Locale = SignedInUser["locale"];

const periodLabel = (period: AppliedDashboardPeriod, locale: Locale): string => {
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

export const presentSummary = ({
  currencies,
  categories,
  period,
  locale,
}: Readonly<{
  currencies: ReadonlyArray<CurrencyTotals>;
  categories: ReadonlyArray<Category>;
  period: AppliedDashboardPeriod;
  locale: Locale;
}>): InicioSummary => {
  const known = new Map<CategoryId, Category>(
    categories.map((category) => [category.id, category])
  );

  return {
    requested: period.requested,
    period: periodLabel(period, locale),
    currencies: currencies.map(({ currency, outflow, inflow }) => ({
      currency,
      spent: formatMoneyWithCode({ money: outflow.sum, locale }),
      inflow: formatMoneyWithCode({ money: inflow.sum, locale }),
      bars: outflow.categories.flatMap(({ categoryId, sum, share }) =>
        Option.match(Option.fromUndefinedOr(known.get(categoryId)), {
          onNone: () => [],
          onSome: (category) => [
            {
              category,
              tone: categoryTone(category.id),
              amount: formatMoneyWithCode({ money: sum, locale }),
              share,
            },
          ],
        })
      ),
    })),
  };
};

const uncategorized = "Sin categoría";

const calendarDay = (format: Intl.DateTimeFormat, epochMillis: number): string =>
  format
    .formatToParts(epochMillis)
    .filter((part) => part.type !== "literal")
    .map((part) => part.value)
    .join("-");

export const presentFeedRows = ({
  transactions,
  categories,
  user,
  now,
}: Readonly<{
  transactions: ReadonlyArray<Transaction>;
  categories: ReadonlyArray<Category>;
  user: SignedInUser;
  now: DateTime.Utc;
}>): ReadonlyArray<FeedRow> => {
  const labels = new Map<CategoryId, string>(
    categories.map((category) => [category.id, category.label])
  );

  const key = new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: user.timeZone,
  });

  const year = new Intl.DateTimeFormat("en-US", { year: "numeric", timeZone: user.timeZone });
  const currentYear = year.format(DateTime.toEpochMillis(now));

  const thisYear = new Intl.DateTimeFormat(user.locale, {
    day: "numeric",
    month: "short",
    timeZone: user.timeZone,
  });

  const otherYear = new Intl.DateTimeFormat(user.locale, {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: user.timeZone,
  });

  return transactions.map((transaction) => {
    const categoryLabel = labels.get(transaction.categoryId) ?? uncategorized;
    const occurred = DateTime.toEpochMillis(transaction.occurredAt);

    return {
      id: transaction.id,
      counterparty: transaction.counterparty,
      categoryId: transaction.categoryId,
      categoryLabel,
      tone: categoryTone(transaction.categoryId),
      amount: formatMoneyWithCode({ money: transaction.money, locale: user.locale }),
      direction: transaction.direction,
      dayKey: calendarDay(key, occurred),
      day: (year.format(occurred) === currentYear ? thisYear : otherYear).format(occurred),
    };
  });
};

export type FeedDay = Readonly<{ day: string; rows: ReadonlyArray<FeedRow> }>;

export const feedDays = (rows: ReadonlyArray<FeedRow>): ReadonlyArray<FeedDay> =>
  Arr.isReadonlyArrayNonEmpty(rows)
    ? Arr.groupWith(rows, (left, right) => left.dayKey === right.dayKey).map((group) => ({
        day: group[0].day,
        rows: group,
      }))
    : [];
