import { BigDecimal } from "effect";
import type { JSX } from "react";
import { formatMoney } from "@/transport/money";
import type { Transaction } from "./presentation";

type SummaryProps = Readonly<{
  scope: string;
  partial: boolean;
  transactions: ReadonlyArray<Transaction>;
  locale: string;
}>;

const totalFor = ({
  transactions,
  currency,
  direction,
  locale,
}: Pick<SummaryProps, "transactions" | "locale"> &
  Readonly<{
    currency: Transaction["money"]["currency"];
    direction: Transaction["direction"];
  }>): string =>
  formatMoney({
    locale,
    money: {
      currency,
      amount: BigDecimal.sumAll(
        transactions.flatMap((record) =>
          record.money.currency === currency && record.direction === direction
            ? [record.money.amount]
            : []
        )
      ),
    },
  });

const CurrencySummary = ({
  currency,
  transactions,
  locale,
}: Pick<SummaryProps, "transactions" | "locale"> &
  Readonly<{ currency: Transaction["money"]["currency"] }>): JSX.Element => (
  <div>
    <span data-transaction-slot="transaction-summary-currency">{currency}</span>
    <dl data-transaction-slot="transaction-summary-totals">
      <div>
        <dt>Ingresos</dt>
        <dd>{totalFor({ transactions, currency, locale, direction: "inflow" })}</dd>
      </div>
      <div>
        <dt>Gastos</dt>
        <dd>{totalFor({ transactions, currency, locale, direction: "outflow" })}</dd>
      </div>
    </dl>
  </div>
);

export const TransactionSummary = (props: SummaryProps): JSX.Element => {
  const currencies = Array.from(new Set(props.transactions.map((record) => record.money.currency)));

  return (
    <section aria-label="Resumen de transacciones" data-transaction-slot="transaction-summary">
      <h2>{props.partial ? "Resumen de transacciones cargadas" : "Resumen"}</h2>
      <p className="text-sm text-muted-foreground">
        {props.transactions.length}{" "}
        {props.transactions.length === 1 ? "transacción" : "transacciones"} · {props.scope}
      </p>
      {currencies.map((currency) => (
        <CurrencySummary
          key={currency}
          currency={currency}
          transactions={props.transactions}
          locale={props.locale}
        />
      ))}
    </section>
  );
};
