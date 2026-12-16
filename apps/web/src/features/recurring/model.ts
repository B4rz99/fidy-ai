import { DateTime, Option } from "effect";
import type { CanonicalInput, CanonicalSuccess } from "@/transport/client";
import { formatMoneyWithCode } from "@/transport/money";
import { monthLabel } from "@/ui/month-labels";

export type WorkspaceReadState = "current" | "refreshing" | "stale";

export type Workspace = CanonicalSuccess<"recurringPlans.getRecurringWorkspace">["data"];

export type Occurrence = Workspace["occurrences"][number];

export type Plan = Workspace["document"]["plans"][number];

export type PlanInput = Plan["revisions"][number]["plan"];

export type Edit = CanonicalInput<"recurringPlans.applyRecurringEdit">["payload"]["edit"];

export type Filters = Omit<
  CanonicalInput<"recurringPlans.getRecurringWorkspace">["query"],
  "month" | "previousMonth" | "view"
>;

export type Category = CanonicalSuccess<"categories.listCategories">["data"][number];

export type Save = (edit: Edit, onSaved?: () => void) => void;

export type CreationReceipt = Readonly<{ planId: Plan["id"]; date: string; transactionId: string }>;

export type CreationResultProps = Readonly<{
  receipt: CreationReceipt;
  minimumRevision: Workspace["document"]["revision"];
  categories: ReadonlyArray<Category>;
  disabled: boolean;
  save: Save;
  close: () => void;
}>;

type CurrentPlanObservation = Readonly<{ date: string; settings: PlanInput }>;

const observeCurrentPlan = (plan: Plan): CurrentPlanObservation => {
  const now = DateTime.nowUnsafe();

  const revision =
    plan.revisions.findLast(
      (entry) =>
        entry.from <=
        DateTime.formatIsoDate(DateTime.makeZonedUnsafe(now, { timeZone: entry.plan.timeZone }))
    ) ?? plan.revisions[0];

  return {
    date: DateTime.formatIsoDate(
      DateTime.makeZonedUnsafe(now, { timeZone: revision.plan.timeZone })
    ),
    settings: revision.plan,
  };
};

export const planToday = (plan: Plan): string => observeCurrentPlan(plan).date;

export const currentPlan = (plan: Plan): PlanInput => observeCurrentPlan(plan).settings;

export const planStatus = (plan: Plan): "scheduled" | "stopped" | "paused" | "active" => {
  const { date, settings } = observeCurrentPlan(plan);

  if (plan.stoppedOn !== undefined && date >= plan.stoppedOn) return "stopped";

  if (
    plan.pauses.some(
      (pause) => date >= pause.from && (pause.through === undefined || date < pause.through)
    )
  ) {
    return "paused";
  }

  return date < settings.firstDate ? "scheduled" : "active";
};

export const frequencies = [
  ["weekly", "Cada semana"],
  ["fortnightly", "Cada 2 semanas"],
  ["twice-monthly", "Dos veces al mes"],
  ["monthly", "Cada mes"],
  ["quarterly", "Cada 3 meses"],
  ["half-yearly", "Cada 6 meses"],
  ["yearly", "Cada año"],
] as const;

export const kinds = [
  ["income", "Ingresos"],
  ["expense", "Gastos"],
  ["transfer", "Transferencias"],
] as const;

export const statuses = {
  upcoming: "Próximos",
  unconfirmed: "Sin confirmar",
  partial: "Parcial",
  completed: "Completados",
  skipped: "Omitido",
} as const;

export const money = (value: Occurrence["completed"]): string =>
  formatMoneyWithCode({ locale: "es-CO", money: value });

export const expectedAmount = (item: Occurrence): string => {
  if (item.status === "completed") return money(item.completed);

  if (item.plan.money === undefined) return "Por confirmar";

  return `${money(item.plan.money)}${item.plan.amountMode === "estimated" ? " · Estimado" : ""}`;
};

export const planAmountLabel = (plan: PlanInput): string => {
  if (plan.money === undefined) return "Por confirmar";

  return `${money(plan.money)}${plan.amountMode === "estimated" ? " · Estimado" : ""}`;
};

export const frequencyLabel = (plan: PlanInput): string =>
  frequencies.find(([frequency]) => frequency === plan.frequency)?.[1] ?? plan.frequency;

export const planDistinction = (plan: PlanInput): string =>
  `${planAmountLabel(plan)}, ${frequencyLabel(plan).toLowerCase()}`;

export const planLinkLabel = (plan: PlanInput): string =>
  `${plan.name} · ${planAmountLabel(plan)} · ${frequencyLabel(plan)}`;

const startDateFormatter = new Intl.DateTimeFormat("es-CO", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

export const startDateLabel = (date: string): string => {
  const parts = startDateFormatter.formatToParts(
    DateTime.toEpochMillis(DateTime.makeUnsafe(`${date}T00:00:00Z`))
  );

  const pick = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value.replace(/\.$/, "") ?? "";

  return `${pick("day")} ${pick("month")} ${pick("year")}`;
};

export const dayLabel = (date: string): string =>
  DateTime.format(DateTime.makeUnsafe(date), {
    locale: "es-CO",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

export const shiftMonth = ({ month, step }: Readonly<{ month: string; step: number }>): string =>
  DateTime.makeUnsafe(`${month}-01`)
    .pipe(DateTime.add({ months: step }), DateTime.formatIsoDateUtc)
    .slice(0, "2026-01".length);

export const planningStart = ({ month, today }: Pick<Workspace, "month" | "today">): string =>
  today.startsWith(month) ? today : `${month}-01`;

export const noDateNote = (): Option.Option<string> => Option.none();

export const firstDateNote = ({
  firstDate,
  month,
}: Readonly<{ firstDate: string; month: string }>): Option.Option<string> => {
  const start = firstDate.slice(0, "2026-01".length);

  if (start === "" || start === month) return Option.none();

  if (start > month) {
    return Option.some(
      `Empieza después de ${monthLabel(month)}, así que no aparecerá en este mes.`
    );
  }

  const span = start === shiftMonth({ month, step: -1 }) ? "en" : "desde";

  return Option.some(
    `Empieza antes de ${monthLabel(month)}, así que también tendrá pagos ${span} ${monthLabel(start)}.`
  );
};

export const planFromTransaction = ({
  transaction,
  timeZone,
}: Readonly<{
  transaction: CanonicalSuccess<"transactions.listTransactions">["data"][number];
  timeZone: PlanInput["timeZone"];
}>): Partial<PlanInput> & Pick<PlanInput, "timeZone"> => ({
  name: Option.getOrElse(transaction.counterparty, () => "Nuevo recurrente"),
  kind: transaction.direction === "inflow" ? "income" : "expense",
  currency: transaction.money.currency,
  money: transaction.money,
  amountMode: "fixed",
  frequency: "monthly",
  timeZone,
  firstDate: DateTime.formatIsoDate(DateTime.makeZonedUnsafe(transaction.occurredAt, { timeZone })),
  categoryId: transaction.categoryId,
  ...Option.match(transaction.counterparty, {
    onNone: () => ({}),
    onSome: (counterparty) => ({ counterparty }),
  }),
});

export const transferLabel = (items: ReadonlyArray<Occurrence>): string => {
  const transfers = items.filter((item) => item.plan.kind === "transfer");

  if (!transfers.some((item) => item.plan.cardPayment === true)) return "Transferencias";

  return transfers.every((item) => item.plan.cardPayment === true)
    ? "Pagos de tarjeta"
    : "Tarjetas y transferencias";
};
