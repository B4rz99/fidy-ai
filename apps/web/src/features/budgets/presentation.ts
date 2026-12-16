import { BigDecimal } from "effect";
import type { CanonicalSuccess } from "@/transport/client";
import { formatMoneyWithCode } from "@/transport/money";

export type Budget = CanonicalSuccess<"budgets.listBudgets">["data"][number];

export type BudgetReport = Omit<CanonicalSuccess<"budgets.getBudgetStatus">["data"], "budgets">;

export type BudgetStatus = BudgetReport["statuses"][number];

export type Category = CanonicalSuccess<"categories.listCategories">["data"][number];

export type CurrentUser = CanonicalSuccess<"identity.getCurrentUser">["data"];

export const defaultBudgetGroup = (label: string): string => {
  if (["Vivienda", "Servicios"].includes(label)) return "Hogar";

  if (["Restaurantes", "Domicilios", "Mercado"].includes(label)) return "Alimentación";

  if (["Transporte", "Viajes"].includes(label)) return "Movilidad";

  if (["Salud", "Educación"].includes(label)) return "Bienestar";

  return "Otros gastos";
};

export const budgetRemaining = (status: BudgetStatus): BigDecimal.BigDecimal =>
  BigDecimal.subtract(status.budget.cap.amount, status.spent.amount);

export const budgetPercentage = ({
  cap,
  spent,
}: Readonly<{
  cap: Readonly<BigDecimal.BigDecimal>;
  spent: Readonly<BigDecimal.BigDecimal>;
}>): number =>
  Math.min(
    100,
    Math.max(
      0,
      spent.pipe(
        BigDecimal.divideUnsafe(cap),
        BigDecimal.multiply(BigDecimal.make(100n, 0)),
        BigDecimal.toNumberUnsafe
      )
    )
  );

export const budgetFigures = ({
  statuses,
  locale,
}: Readonly<{ statuses: ReadonlyArray<BudgetStatus>; locale: string }>): ReadonlyArray<
  Readonly<{
    currency: Budget["cap"]["currency"];
    budgeted: string;
    spent: string;
    remaining: string;
    over: boolean;
    percentage: number;
  }>
> =>
  [...new Set(statuses.map((status) => status.budget.cap.currency))].sort().map((currency) => {
    const selected = statuses.filter((status) => status.budget.cap.currency === currency);
    const cap = BigDecimal.sumAll(selected.map((status) => status.budget.cap.amount));
    const spent = BigDecimal.sumAll(selected.map((status) => status.spent.amount));
    const remaining = BigDecimal.subtract(cap, spent);

    const format = (amount: BigDecimal.BigDecimal): string =>
      formatMoneyWithCode({ locale, money: { amount, currency } });

    return {
      currency,
      budgeted: format(cap),
      spent: format(spent),
      remaining: format(remaining),
      over: BigDecimal.isNegative(remaining),
      percentage: budgetPercentage({ cap, spent }),
    };
  });

export type SummaryFigure = Readonly<{
  currency: Budget["cap"]["currency"];
  income: string;
  expenses: string;
  budgetedExpenses: string;
  unbudgetedExpenses: string;
  budgeted: string;
  balance: string;
  unallocated: string;
  overallocated: boolean;
  allocationAmount: string;
  remaining: string;
  over: boolean;
  percentage: number;
}>;

export const summaryFigures = ({
  report,
  locale,
}: Readonly<{ report: BudgetReport; locale: string }>): ReadonlyArray<SummaryFigure> =>
  [
    ...new Set([
      ...report.statuses.map((status) => status.budget.cap.currency),
      ...report.cashFlow.income.map((money) => money.currency),
      ...report.cashFlow.expenses.map((money) => money.currency),
    ]),
  ]
    .sort()
    .map((currency) => {
      const income = BigDecimal.sumAll(
        report.cashFlow.income.flatMap((money) =>
          money.currency === currency ? [money.amount] : []
        )
      );

      const expenses = BigDecimal.sumAll(
        report.cashFlow.expenses.flatMap((money) =>
          money.currency === currency ? [money.amount] : []
        )
      );

      const cap = BigDecimal.sumAll(
        report.statuses.flatMap((status) =>
          status.budget.cap.currency === currency ? [status.budget.cap.amount] : []
        )
      );

      const remaining = BigDecimal.subtract(cap, expenses);

      const format = (amount: BigDecimal.BigDecimal): string =>
        formatMoneyWithCode({ locale, money: { currency, amount } });

      return {
        currency,
        income: format(income),
        expenses: format(expenses),
        budgetedExpenses: format(
          BigDecimal.sumAll(
            report.statuses.flatMap((status) =>
              status.spent.currency === currency ? [status.spent.amount] : []
            )
          )
        ),
        unbudgetedExpenses: format(
          BigDecimal.sumAll(
            report.unbudgetedExpenses.flatMap((expense) =>
              expense.spent.currency === currency ? [expense.spent.amount] : []
            )
          )
        ),
        budgeted: format(cap),
        balance: income.pipe(BigDecimal.subtract(expenses), format),
        unallocated: income.pipe(BigDecimal.subtract(cap), format),
        overallocated: BigDecimal.isGreaterThan(cap, income),
        allocationAmount: income.pipe(BigDecimal.subtract(cap), BigDecimal.abs, format),
        remaining: format(remaining),
        over: BigDecimal.isNegative(remaining),
        percentage: BigDecimal.isZero(cap) ? 0 : budgetPercentage({ cap, spent: expenses }),
      };
    });
