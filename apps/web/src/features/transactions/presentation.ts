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

export type TransactionListRow<Record extends TransactionPresentationRecord = Transaction> =
  Readonly<{
    transaction: Record;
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

type RowPresentation = Readonly<{
  categories: ReadonlyArray<TransactionPresentationCategory>;
  counterpartyFallback: string;
  locale: string;
  timeZone: string;
}>;

const rowPresenter = <Record extends TransactionPresentationRecord>({
  categories,
  counterpartyFallback,
  locale,
  timeZone,
}: RowPresentation): ((transaction: Record) => TransactionListRow<Record>) => {
  const categoryLabels = new Map(categories.map(({ id, label }) => [id, label]));

  const dateFormatter = new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone,
  });

  const occurredOnFormatter = occurrenceFormatter(locale, timeZone);

  return (transaction) => ({
    transaction,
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
  });
};

export const presentTransactionRows = <
  Records extends ReadonlyArray<TransactionPresentationRecord>,
>({
  transactions,
  ...presentation
}: RowPresentation & Readonly<{ transactions: Records }>): Array.ReadonlyArray.With<
  Records,
  TransactionListRow<Records[number]>
> => Array.map(transactions, rowPresenter<Records[number]>(presentation));

export const retainedTransactionRows = (
  presentation: RowPresentation
): ((transactions: ReadonlyArray<Transaction>) => ReadonlyArray<TransactionListRow>) => {
  const present = rowPresenter<Transaction>(presentation);
  const retained = new WeakMap<Transaction, TransactionListRow>();

  const rowOf = (transaction: Transaction): TransactionListRow => {
    const row = retained.get(transaction) ?? present(transaction);
    retained.set(transaction, row);

    return row;
  };

  return (transactions) => transactions.map(rowOf);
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
