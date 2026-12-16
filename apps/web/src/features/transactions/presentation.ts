import type { CanonicalSuccess } from "@/transport/client";
import { Array, BigDecimal, DateTime, Option } from "effect";
import { formatMoneyWithCode } from "@/transport/money";

export type CurrentUser = CanonicalSuccess<"identity.getCurrentUser">["data"];

export type Category = CanonicalSuccess<"categories.listCategories">["data"][number];

export type LinkedPair = Extract<
  CanonicalSuccess<"transactions.getTransaction">["data"]["reconciliation"],
  { kind: "linked" }
>;

export type CaptureSources = CanonicalSuccess<"transactions.getTransaction">["data"]["sources"];

export type OriginalTransactions = Pick<LinkedPair, "firstTransaction" | "secondTransaction">;

export type Transaction = CanonicalSuccess<"transactions.listTransactions">["data"][number];

export type CurrentMonthPeriod = Readonly<{
  from: DateTime.Utc;
  to: DateTime.Utc;
  timeZone: string;
}>;

export const deriveCurrentMonthPeriod = ({
  now,
  timeZone,
}: Readonly<{
  now: DateTime.Utc;
  timeZone: string;
}>): CurrentMonthPeriod => {
  const zonedNow = DateTime.setZone(now, DateTime.zoneMakeNamedUnsafe(timeZone));
  const zonedFrom = DateTime.startOf(zonedNow, "month");

  return {
    from: DateTime.toUtc(zonedFrom),
    to: zonedFrom.pipe(DateTime.add({ months: 1 }), DateTime.toUtc),
    timeZone,
  };
};

export type TransactionListRow = Readonly<{
  id: string;
  categoryId: string;
  categoryLabel: string;
  counterpartyLabel: string;
  direction: Transaction["direction"];
  transactionTypeLabel: "Gasto" | "Ingreso";
  moneyText: string;
  money: Transaction["money"];
  dateLabel: string;
  occurredOnText: string;
}>;

const occurrenceFormatter = (locale: string, timeZone: string): Intl.DateTimeFormat =>
  new Intl.DateTimeFormat(locale, {
    day: "2-digit",
    month: "2-digit",
    timeZone,
    year: "numeric",
  });

const occurrenceText = (
  formatter: Intl.DateTimeFormat,
  occurredAt: Transaction["occurredAt"]
): string => {
  const parts = formatter.formatToParts(occurredAt.epochMilliseconds);

  const valueOf = (type: "day" | "month" | "year"): string =>
    Option.fromNullishOr(parts.find((part) => part.type === type)).pipe(
      Option.map((part) => part.value),
      Option.getOrElse(() => "")
    );

  return `${valueOf("day")}-${valueOf("month")}-${valueOf("year")}`;
};

export const formatOccurrence = ({
  locale,
  occurredAt,
  timeZone,
}: Readonly<{
  locale: string;
  occurredAt: Transaction["occurredAt"];
  timeZone: string;
}>): string => occurrenceText(occurrenceFormatter(locale, timeZone), occurredAt);

export type TransactionPresentationCategory = Readonly<{
  id: string;
  label: string;
}>;

export type TransactionPresentationRecord = Readonly<{
  id: string;
  money: Transaction["money"];
  counterparty: Transaction["counterparty"];
  direction: Transaction["direction"];
  categoryId: string;
  occurredAt: Transaction["occurredAt"];
}>;

export const presentTransactionRows = <
  Records extends ReadonlyArray<TransactionPresentationRecord>,
>({
  categories,
  counterpartyFallback,
  locale,
  timeZone,
  transactions,
}: Readonly<{
  categories: ReadonlyArray<TransactionPresentationCategory>;
  counterpartyFallback: string;
  locale: string;
  timeZone: string;
  transactions: Records;
}>): Array.ReadonlyArray.With<Records, TransactionListRow> => {
  const categoryLabels = new Map(categories.map(({ id, label }) => [id, label]));

  const dateFormatter = new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone,
  });

  const occurredOnFormatter = occurrenceFormatter(locale, timeZone);

  return Array.map(transactions, (transaction) => ({
    id: transaction.id,
    categoryId: transaction.categoryId,
    categoryLabel: categoryLabels.get(transaction.categoryId) ?? "Categoría no disponible",
    counterpartyLabel: Option.getOrElse(transaction.counterparty, () => counterpartyFallback),
    direction: transaction.direction,
    transactionTypeLabel: transaction.direction === "inflow" ? "Ingreso" : "Gasto",
    money: transaction.money,
    get dateLabel(): string {
      return dateFormatter.format(transaction.occurredAt.epochMilliseconds);
    },
    get moneyText(): string {
      return formatMoneyWithCode({
        locale,
        money: {
          currency: transaction.money.currency,
          amount:
            transaction.direction === "outflow"
              ? BigDecimal.negate(transaction.money.amount)
              : transaction.money.amount,
        },
      });
    },
    occurredOnText: occurrenceText(occurredOnFormatter, transaction.occurredAt),
  }));
};

type PeriodPresentation = Readonly<{
  monthLabel: string;
  timeZone: string;
}>;

export const presentPeriod = ({
  locale,
  period: { from, timeZone },
}: Readonly<{
  locale: string;
  period: CurrentMonthPeriod;
}>): PeriodPresentation => ({
  monthLabel: new Intl.DateTimeFormat(locale, {
    month: "long",
    timeZone,
    year: "numeric",
  }).format(from.epochMilliseconds),
  timeZone,
});
