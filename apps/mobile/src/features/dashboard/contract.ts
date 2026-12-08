import {
  Category,
  CategoryId,
  Currency,
  DashboardPeriod,
  Direction,
  SpendingGroupBy,
  TransactionId,
  WidgetId,
} from "@fidy/server/client";
import { Schema } from "effect";
import { ChartTone } from "../../ui/category-tone";

export const ChartBar = Schema.Struct({
  key: Schema.String,
  label: Schema.String,
  amount: Schema.String,
  share: Schema.Finite,
  tone: ChartTone,
  category: Schema.OptionFromNullOr(Category),
});

export type ChartBar = typeof ChartBar.Type;

export const SpendingGroup = Schema.Struct({
  currency: Currency,
  total: Schema.String,
  bars: Schema.Array(ChartBar),
});

export const SpendingSection = Schema.TaggedStruct("Spending", {
  id: WidgetId,
  title: Schema.String,
  period: Schema.String,
  groupBy: SpendingGroupBy,
  groups: Schema.Array(SpendingGroup),
});

export type SpendingSection = typeof SpendingSection.Type;

export const BudgetMissing = Schema.TaggedStruct("Missing", {});

const statusLabel = { label: Schema.String };

export const BudgetUnder = Schema.TaggedStruct("Under", statusLabel);

export const BudgetReached = Schema.TaggedStruct("Reached", statusLabel);

export const BudgetOver = Schema.TaggedStruct("Over", statusLabel);

export const BudgetStatus = Schema.Union([BudgetUnder, BudgetReached, BudgetOver]);

export const BudgetTracked = Schema.TaggedStruct("Tracked", {
  spent: Schema.String,
  cap: Schema.String,
  share: Schema.Finite,
  status: BudgetStatus,
});

export const BudgetProgressView = Schema.Union([BudgetMissing, BudgetTracked]);

export const BudgetSection = Schema.TaggedStruct("Budget", {
  id: WidgetId,
  title: Schema.String,
  period: Schema.String,
  category: Category,
  tone: ChartTone,
  progress: BudgetProgressView,
});

export type BudgetSection = typeof BudgetSection.Type;

export const RecentRow = Schema.Struct({
  id: TransactionId,
  counterparty: Schema.String,
  category: Category,
  tone: ChartTone,
  amount: Schema.String,
  direction: Direction,
  day: Schema.String,
});

export type RecentRow = typeof RecentRow.Type;

export const RecentSection = Schema.TaggedStruct("Recent", {
  id: WidgetId,
  title: Schema.String,
  rows: Schema.Array(RecentRow),
});

export type RecentSection = typeof RecentSection.Type;

export const MetricSection = Schema.TaggedStruct("Metric", {
  id: WidgetId,
  title: Schema.String,
  period: Schema.String,
  groups: Schema.Array(
    Schema.Struct({ currency: Currency, inflow: Schema.String, outflow: Schema.String })
  ),
});

export type MetricSection = typeof MetricSection.Type;

export const DashboardSection = Schema.Union([
  SpendingSection,
  BudgetSection,
  RecentSection,
  MetricSection,
]);

export type DashboardSection = typeof DashboardSection.Type;

export const DashboardPresentation = Schema.Struct({
  title: Schema.String,
  calculatedAt: Schema.String,
  sections: Schema.Array(DashboardSection),
});

export type DashboardPresentation = typeof DashboardPresentation.Type;

export const DashboardSignedOut = Schema.TaggedStruct("SignedOut", {});

export const DashboardLoading = Schema.TaggedStruct("Loading", {
  period: DashboardPeriod,
  previous: Schema.OptionFromNullOr(DashboardPresentation),
});

export const DashboardReady = Schema.TaggedStruct("Ready", {
  period: DashboardPeriod,
  dashboard: DashboardPresentation,
});

export const DashboardFailed = Schema.TaggedStruct("Failed", { period: DashboardPeriod });

export const DashboardState = Schema.Union([
  DashboardSignedOut,
  DashboardLoading,
  DashboardReady,
  DashboardFailed,
]);

export type DashboardState = typeof DashboardState.Type;

export const SelectPeriod = Schema.TaggedStruct("period", { period: DashboardPeriod });

export const OpenCategory = Schema.TaggedStruct("category", { category: CategoryId });

export const DashboardCommand = Schema.Union([SelectPeriod, OpenCategory]);

export type DashboardCommand = typeof DashboardCommand.Type;

const periodLabels: Readonly<Record<DashboardPeriod, string>> = {
  "this-week": "Esta semana",
  "this-month": "Este mes",
  "last-week": "Semana pasada",
  "last-month": "Mes pasado",
  "last-7-days": "Últimos 7 días",
  "last-30-days": "Últimos 30 días",
};

export const periodChoices: ReadonlyArray<Readonly<{ period: DashboardPeriod; label: string }>> =
  DashboardPeriod.literals.map((period) => ({ period, label: periodLabels[period] }));

export const currentPeriod: DashboardPeriod = "this-month";
