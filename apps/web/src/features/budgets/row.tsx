import { HugeiconsIcon } from "@hugeicons/react";
import { CreditCardIcon, PencilIcon } from "@hugeicons/core-free-icons";
import { Option } from "effect";
import { type JSX } from "react";
import type { SaveState } from "./model";
import { formatMoneyWithCode } from "@/transport/money";
import { formatMoneyInput, moneyInputError } from "@/transport/money-input";
import { Button } from "@/ui/components/button";
import { BudgetSpending } from "./spending";
import { AmountInput } from "@/ui/components/amount-input";
import { IconIndicator } from "@/ui/components/icon-indicator";
import { BudgetBalance, BudgetMeter } from "@/ui/components/budget-meter";
import {
  type BudgetStatus,
  type Category,
  type CurrentUser,
  budgetPercentage,
  budgetRemaining,
} from "./presentation";

type RowProps = Readonly<{
  status: BudgetStatus;
  category: Category;
  user: CurrentUser;
  disabled: boolean;
  amount: string;
  saveState: SaveState;
  onChange: (status: BudgetStatus, amount: string) => void;
  onSave: (status: BudgetStatus, amount: string) => void;
  onSettings: () => void;
}>;

export const BudgetRow = ({
  status,
  category,
  user,
  disabled,
  onSave,
  onSettings,
  amount,
  onChange,
  saveState,
}: RowProps): JSX.Element => {
  const initial = formatMoneyInput(status.budget.cap);

  const submit = (): void => {
    if (!disabled && amount !== initial) onSave(status, amount);
  };

  return (
    <div className="budget-row border-t">
      <div className="budget-tracks items-center gap-4 px-4 py-4">
        <BudgetRowLabel
          category={category}
          disabled={disabled || amount !== initial}
          onSettings={onSettings}
        />
        <BudgetAmount
          status={status}
          category={category}
          disabled={disabled}
          amount={amount}
          invalid={saveState === "failed" && amount !== initial}
          onChange={(value) => onChange(status, value)}
          onSubmit={submit}
        />
        <span className="budget-value text-right whitespace-nowrap tabular-nums">
          <span className="budget-value-label">Gastado</span>
          <BudgetSpending
            category={category}
            spent={status.spent}
            period={status.period}
            user={user}
          />
        </span>
        <RowBalance status={status} user={user} />
      </div>
      {saveState === "failed" && amount !== initial ? (
        <BudgetRowError status={status} amount={amount} disabled={disabled} onRetry={submit} />
      ) : null}
      <div className="budget-progress pl-4">
        <BudgetMeter
          variant="default"
          value={budgetPercentage({
            cap: status.budget.cap.amount,
            spent: status.spent.amount,
          })}
          over={status.type === "over"}
          label={`Gasto de ${category.label}: ${formatMoneyWithCode({ locale: user.locale, money: status.spent })}`}
        />
      </div>
    </div>
  );
};

const BudgetRowError = ({
  status,
  amount,
  disabled,
  onRetry,
}: Pick<RowProps, "status" | "amount" | "disabled"> &
  Readonly<{ onRetry: () => void }>): JSX.Element => (
  <div className="budget-progress flex flex-wrap items-center justify-between gap-2 px-4 pb-3">
    <p id={`budget-error-${status.budget.id}`} className="text-sm text-error-foreground">
      {Option.getOrElse(
        moneyInputError({ text: amount, currency: status.budget.cap.currency }),
        () => "Revisa el importe e intenta guardar de nuevo."
      )}
    </p>
    <Button type="button" variant="outline" disabled={disabled} onClick={onRetry}>
      Reintentar
    </Button>
  </div>
);

const BudgetRowLabel = ({
  category,
  disabled,
  onSettings,
}: Pick<RowProps, "category" | "disabled" | "onSettings">): JSX.Element => (
  <div className="budget-row-label flex min-w-0 items-center gap-2">
    <IconIndicator icon={CreditCardIcon} tone="peach" appearance="category" />
    <span className="budget-name" title={category.label}>
      {category.label}
    </span>
    <Button
      size="icon"
      variant="ghost"
      aria-label={`Configurar ${category.label}`}
      disabled={disabled}
      onClick={onSettings}
    >
      <HugeiconsIcon icon={PencilIcon} strokeWidth={2} />
    </Button>
  </div>
);

const BudgetAmount = ({
  status,
  category,
  disabled,
  amount,
  onChange,
  onSubmit,
  invalid,
}: Pick<RowProps, "status" | "category" | "disabled"> &
  Readonly<{
    amount: string;
    onChange: (value: string) => void;
    onSubmit: () => void;
    invalid: boolean;
  }>): JSX.Element => (
  <form
    className="budget-value"
    onSubmit={(event) => {
      event.preventDefault();
      onSubmit();
    }}
  >
    <span className="budget-value-label">Presupuesto</span>
    <span className="inline-flex max-w-full items-center justify-end gap-2">
      <span id={`budget-currency-${status.budget.id}`} className="text-sm">
        {status.budget.cap.currency}
      </span>
      <AmountInput
        aria-label={`Presupuesto de ${category.label} (${status.budget.cap.currency})`}
        aria-describedby={
          invalid
            ? `budget-currency-${status.budget.id} budget-error-${status.budget.id}`
            : `budget-currency-${status.budget.id}`
        }
        aria-invalid={invalid || undefined}
        width="content"
        value={amount}
        disabled={disabled}
        onValueChange={onChange}
        onBlur={onSubmit}
      />
    </span>
  </form>
);

const RowBalance = ({ status, user }: Pick<RowProps, "status" | "user">): JSX.Element => (
  <div className="budget-value text-right">
    <span className="budget-value-label">{status.type === "over" ? "Excedido" : "Disponible"}</span>
    <BudgetBalance over={status.type === "over"}>
      {formatMoneyWithCode({
        locale: user.locale,
        money: {
          currency: status.budget.cap.currency,
          amount: budgetRemaining(status),
        },
      })}
    </BudgetBalance>
    <span className="sr-only">{status.type === "over" ? "Excedido" : "Disponible"}</span>
  </div>
);
