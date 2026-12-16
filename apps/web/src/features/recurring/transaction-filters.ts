import { DateTime, Option, Predicate, Schema } from "effect";
import {
  type CanonicalInput,
  type CanonicalSuccess,
  Currency,
  RecurringDate,
  TransactionId,
  TransactionQueryValues,
} from "@/transport/client";
import { formatMoneyWithCode } from "@/transport/money";
import { parseMoneyInput } from "@/transport/money-input";

export const maximumSearchLength = 80;

const DraftText = Schema.String.check(Schema.isMaxLength(maximumSearchLength));

const FilterDate = Schema.Union([Schema.Literal(""), RecurringDate]);

export const TransactionFilters = Schema.Struct({
  text: DraftText,
  from: FilterDate,
  to: FilterDate,
  amount: DraftText,
  currency: Schema.Union([Schema.Literal(""), Currency]),
  direction: Schema.Literals(["", "inflow", "outflow"]),
});

export type TransactionFilters = typeof TransactionFilters.Type;

export const TransactionBrowserState = Schema.Struct({
  draft: TransactionFilters,
  applied: TransactionFilters,
  cursors: Schema.Array(TransactionQueryValues.fields.cursor),
  selectedId: Schema.optional(TransactionId),
});

export type TransactionBrowserState = typeof TransactionBrowserState.Type;

export type TransactionBrowserControl = Readonly<{
  state: TransactionBrowserState;
  change: (state: TransactionBrowserState) => void;
  select: (id: TransactionId) => void;
  clear: () => void;
}>;

export type TransactionSearch = Readonly<{
  filters: CanonicalInput<"transactions.listTransactions">["query"];
  text: Option.Option<string>;
}>;

export const emptyTransactionFilters: TransactionFilters = {
  text: "",
  from: "",
  to: "",
  amount: "",
  currency: "",
  direction: "",
};

const transactionPageSize = 20;

const localMidnight = (date: string, timeZone: string): DateTime.Zoned =>
  DateTime.makeZonedUnsafe(`${date}T00:00:00`, { timeZone, adjustForTimeZone: true });

const dateFilters = ({
  draft,
  timeZone,
}: Readonly<{ draft: TransactionFilters; timeZone: string }>): Pick<
  TransactionSearch["filters"],
  "from" | "to"
> => ({
  ...Option.match(Option.liftPredicate(draft.from, Predicate.isTruthy), {
    onNone: () => ({}),
    onSome: (from) => ({ from: DateTime.toUtc(localMidnight(from, timeZone)) }),
  }),
  ...Option.match(Option.liftPredicate(draft.to, Predicate.isTruthy), {
    onNone: () => ({}),
    onSome: (to) => ({
      to: localMidnight(to, timeZone).pipe(DateTime.add({ days: 1 }), DateTime.toUtc),
    }),
  }),
});

const invalidDraft = (draft: TransactionFilters): boolean => {
  const text = draft.text.trim();

  return (
    (text !== "" && (text.length < 2 || text.length > maximumSearchLength)) ||
    (draft.from !== "" && draft.to !== "" && draft.from > draft.to)
  );
};

export const transactionSearch = ({
  draft,
  timeZone,
}: Readonly<{ draft: TransactionFilters; timeZone: string }>): Option.Option<TransactionSearch> => {
  if (invalidDraft(draft)) return Option.none();
  const currency = Schema.decodeUnknownOption(Currency)(draft.currency);

  const amount = Option.flatMap(currency, (value) =>
    parseMoneyInput({ text: draft.amount, currency: value })
  );

  if (draft.amount !== "" && Option.isNone(amount)) return Option.none();

  const filters: TransactionSearch["filters"] = {
    limit: transactionPageSize,
    ...dateFilters({ draft, timeZone }),
    ...Option.match(currency, { onNone: () => ({}), onSome: (currency) => ({ currency }) }),
    ...Option.match(amount, { onNone: () => ({}), onSome: (money) => ({ amount: money.amount }) }),
  };

  if (draft.direction === "inflow" || draft.direction === "outflow") {
    return Option.some({
      filters: { ...filters, direction: draft.direction },
      text: Option.fromNullishOr(draft.text.trim() || undefined),
    });
  }

  return Option.some({ filters, text: Option.fromNullishOr(draft.text.trim() || undefined) });
};

export const transactionDate = ({
  transaction,
  timeZone,
}: Readonly<{
  transaction: CanonicalSuccess<"transactions.listTransactions">["data"][number];
  timeZone: string;
}>): string =>
  DateTime.format(transaction.occurredAt, {
    locale: "es-CO",
    timeZone,
    day: "numeric",
    month: "short",
    year: "numeric",
  });

export const transactionScope = ({
  query,
  timeZone,
}: Readonly<{ query: TransactionSearch; timeZone: string }>): string => {
  const { filters } = query;

  const date = (value: DateTime.Utc): string =>
    DateTime.format(value, {
      locale: "es-CO",
      timeZone,
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    });

  const direction =
    filters.direction === undefined
      ? "Todas las direcciones"
      : { inflow: "Entradas", outflow: "Salidas" }[filters.direction];

  const amount =
    filters.amount === undefined || filters.currency === undefined
      ? []
      : [
          `Importe exacto: ${formatMoneyWithCode({ locale: "es-CO", money: { amount: filters.amount, currency: filters.currency } })}`,
        ];

  return [
    filters.currency ?? "Todas las monedas",
    direction,
    ...amount,
    ...query.text.pipe(
      Option.map((text) => `Texto: ${text}`),
      Option.toArray
    ),
    filters.from === undefined ? "Sin fecha inicial" : `Desde ${date(filters.from)}`,
    filters.to === undefined
      ? "Sin fecha final"
      : `Hasta ${filters.to.pipe(DateTime.subtract({ milliseconds: 1 }), date)}`,
  ].join(" · ");
};
