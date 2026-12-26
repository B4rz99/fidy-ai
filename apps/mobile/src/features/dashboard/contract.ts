import {
  Category,
  CategoryId,
  Currency,
  DashboardPeriod,
  Direction,
  TransactionId,
} from "@fidy/server/client";
import { Schema } from "effect";
import { ChartTone } from "@/ui/category-tone";

export const SpendingBar = Schema.Struct({
  category: Category,
  tone: ChartTone,
  amount: Schema.String,
  share: Schema.Finite,
});

export type SpendingBar = typeof SpendingBar.Type;

export const CurrencySummary = Schema.Struct({
  currency: Currency,
  spent: Schema.String,
  inflow: Schema.String,
  bars: Schema.Array(SpendingBar),
});

export type CurrencySummary = typeof CurrencySummary.Type;

export const InicioSummary = Schema.Struct({
  requested: DashboardPeriod,
  period: Schema.String,
  currencies: Schema.Array(CurrencySummary),
});

export type InicioSummary = typeof InicioSummary.Type;

export const DashboardSignedOut = Schema.TaggedStruct("SignedOut", {});

export const DashboardLoading = Schema.TaggedStruct("Loading", {
  period: DashboardPeriod,
  previous: Schema.OptionFromNullOr(InicioSummary),
});

export const DashboardReady = Schema.TaggedStruct("Ready", {
  period: DashboardPeriod,
  summary: InicioSummary,
  refreshFailed: Schema.Boolean,
});

export const DashboardFailed = Schema.TaggedStruct("Failed", { period: DashboardPeriod });

export const DashboardState = Schema.Union([
  DashboardSignedOut,
  DashboardLoading,
  DashboardReady,
  DashboardFailed,
]);

export type DashboardState = typeof DashboardState.Type;

export const FeedRow = Schema.Struct({
  id: TransactionId,
  counterparty: Schema.OptionFromNullOr(Schema.String),
  categoryId: CategoryId,
  categoryLabel: Schema.String,
  tone: ChartTone,
  amount: Schema.String,
  direction: Direction,
  dayKey: Schema.String,
  day: Schema.String,
});

export type FeedRow = typeof FeedRow.Type;

export const FeedSignedOut = Schema.TaggedStruct("SignedOut", {});

export const FeedLoading = Schema.TaggedStruct("Loading", {});

export const FeedReady = Schema.TaggedStruct("Ready", {
  rows: Schema.Array(FeedRow),
  cursor: Schema.OptionFromNullOr(Schema.String),
  categories: Schema.Array(Category),
  refreshFailed: Schema.Boolean,
});

export const FeedFailed = Schema.TaggedStruct("Failed", {});

export const FeedState = Schema.Union([FeedSignedOut, FeedLoading, FeedReady, FeedFailed]);

export type FeedState = typeof FeedState.Type;

export const FocusedBar = Schema.Struct({ currency: Currency, category: CategoryId });

export type FocusedBar = typeof FocusedBar.Type;

export const FocusedBars = Schema.Record(Currency, Schema.optionalKey(CategoryId));

export type FocusedBars = typeof FocusedBars.Type;

const barLimit = 6;

export const drawnBars = ({ bars }: CurrencySummary): ReadonlyArray<SpendingBar> =>
  bars.slice(0, barLimit);

export const FocusBar = Schema.TaggedStruct("focus", { bar: FocusedBar });

export const SelectPeriod = Schema.TaggedStruct("period", { period: DashboardPeriod });

export const OpenCategory = Schema.TaggedStruct("category", { category: CategoryId });

export const MoreTransactions = Schema.TaggedStruct("more", {});

export const RefreshDashboard = Schema.TaggedStruct("refresh", {});

export const DashboardCommand = Schema.Union([
  SelectPeriod,
  FocusBar,
  OpenCategory,
  MoreTransactions,
  RefreshDashboard,
]);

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
