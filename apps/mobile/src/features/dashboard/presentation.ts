import {
  type DashboardView,
  type DashboardWidgetView,
  formatMoney,
  formatMoneyWithCode,
} from "@fidy/server/client";
import { BigDecimal, DateTime, Match, Option } from "effect";
import { categoryTone } from "../../ui/category-tone";
import { moneyShare } from "../../ui/money";
import {
  BudgetMissing,
  BudgetSection,
  BudgetTracked,
  type ChartBar,
  type DashboardPresentation,
  type DashboardSection,
  MetricSection,
  RecentSection,
  SpendingSection,
} from "./contract";

type Locale = DashboardView["context"]["locale"];

type Widget = DashboardWidgetView["widget"];

type Result<Type extends Widget["type"]> = Extract<
  DashboardWidgetView,
  { readonly widget: { readonly type: Type } }
>["result"];

type Bucket = Result<"spending-chart">["buckets"][number];

type AppliedPeriod = Result<"spending-chart">["appliedPeriod"];

type ViewNode = DashboardView["layout"];

const zero = BigDecimal.make(0n, 0);

const monthKeyLength = "YYYY-MM".length;

const viewLeaves = (node: ViewNode): ReadonlyArray<DashboardWidgetView> =>
  node.kind === "leaf" ? [node.widget] : node.children.flatMap((child) => viewLeaves(child.node));

const titleOf = (widget: Widget): string =>
  widget.title ??
  Match.value(widget).pipe(
    Match.discriminatorsExhaustive("type")({
      "spending-chart": () => "Gastos",
      "budget-bar": () => "Presupuesto",
      "transaction-list": () => "Transacciones recientes",
      "custom-metric": ({ label }) => label,
    })
  );

const periodLabel = (period: AppliedPeriod, locale: Locale): string => {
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

const calendarLabel = (
  value: string,
  locale: Locale,
  options: Intl.DateTimeFormatOptions
): string =>
  new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(
    Date.parse(value.length === monthKeyLength ? `${value}-01T00:00:00Z` : `${value}T00:00:00Z`)
  );

const bucketLabel = (key: Bucket["key"], locale: Locale): Omit<ChartBar, "amount" | "share"> =>
  Match.value(key).pipe(
    Match.discriminatorsExhaustive("kind")({
      category: ({ category }) => ({
        key: category.id,
        label: category.label,
        tone: categoryTone(category.id),
        category: Option.some(category),
      }),
      day: ({ date }) => ({
        key: date,
        label: calendarLabel(date, locale, { day: "numeric", month: "short" }),
        tone: "sage" as const,
        category: Option.none(),
      }),
      month: ({ month }) => ({
        key: month,
        label: calendarLabel(month, locale, { month: "short", year: "numeric" }),
        tone: "sage" as const,
        category: Option.none(),
      }),
    })
  );

const spendingSection = (
  widget: Extract<Widget, { readonly type: "spending-chart" }>,
  result: Result<"spending-chart">,
  locale: Locale
): DashboardSection => {
  const currencies = [
    ...new Set(
      result.buckets.flatMap((bucket) => bucket.moneyGroups.map((group) => group.currency))
    ),
  ];

  const groups = currencies.map((currency) => {
    const spent = result.buckets.flatMap((bucket) => {
      const group = bucket.moneyGroups.find((candidate) => candidate.currency === currency);
      const outflow = group?.outflow.amount ?? zero;

      return bucket.key.kind === "category" && !BigDecimal.isPositive(outflow)
        ? []
        : [{ bucket, outflow }];
    });

    const largest = spent.reduce(
      (maximum, { outflow }) => (BigDecimal.isGreaterThan(outflow, maximum) ? outflow : maximum),
      zero
    );

    const total = spent.reduce((sum, { outflow }) => BigDecimal.sum(sum, outflow), zero);

    return {
      currency,
      total: formatMoneyWithCode({ money: { amount: total, currency }, locale }),
      bars: spent.map(({ bucket, outflow }) => ({
        ...bucketLabel(bucket.key, locale),
        amount: formatMoney({ money: { amount: outflow, currency }, locale }),
        share: moneyShare({ part: outflow, whole: largest }),
      })),
    };
  });

  return SpendingSection.make({
    id: widget.id,
    title: titleOf(widget),
    period: periodLabel(result.appliedPeriod, locale),
    groupBy: widget.groupBy,
    groups,
  });
};

const budgetSection = (
  widget: Extract<Widget, { readonly type: "budget-bar" }>,
  result: Result<"budget-bar">,
  locale: Locale
): DashboardSection =>
  BudgetSection.make({
    id: widget.id,
    title: titleOf(widget),
    period: periodLabel(result.appliedPeriod, locale),
    category: result.category,
    tone: categoryTone(result.category.id),
    progress:
      result.availability === "missing-budget"
        ? BudgetMissing.make({})
        : BudgetTracked.make({
            spent: formatMoneyWithCode({ money: result.spent, locale }),
            cap: formatMoneyWithCode({ money: result.cap, locale }),
            share: moneyShare({ part: result.spent.amount, whole: result.cap.amount }),
            over: result.status.type === "over",
            status: Match.value(result.status).pipe(
              Match.discriminatorsExhaustive("type")({
                under: ({ remaining }) => `Disponible ${formatMoney({ money: remaining, locale })}`,
                reached: () => "Presupuesto alcanzado",
                over: ({ overBy }) => `Excedido por ${formatMoney({ money: overBy, locale })}`,
              })
            ),
          }),
  });

const recentSection = (
  widget: Extract<Widget, { readonly type: "transaction-list" }>,
  result: Result<"transaction-list">,
  context: DashboardView["context"]
): DashboardSection => {
  const day = new Intl.DateTimeFormat(context.locale, {
    day: "numeric",
    month: "short",
    timeZone: context.timeZone,
  });

  const format =
    new Set(result.transactions.map((transaction) => transaction.money.currency)).size > 1
      ? formatMoneyWithCode
      : formatMoney;

  return RecentSection.make({
    id: widget.id,
    title: titleOf(widget),
    rows: result.transactions.map((transaction) => ({
      id: transaction.id,
      counterparty: Option.getOrElse(transaction.counterparty, () => transaction.category.label),
      category: transaction.category,
      tone: categoryTone(transaction.category.id),
      amount: format({ money: transaction.money, locale: context.locale }),
      direction: transaction.direction,
      day: day.format(DateTime.toEpochMillis(transaction.occurredAt)),
    })),
  });
};

const metricSection = (
  widget: Extract<Widget, { readonly type: "custom-metric" }>,
  result: Result<"custom-metric">,
  locale: Locale
): DashboardSection =>
  MetricSection.make({
    id: widget.id,
    title: titleOf(widget),
    period: periodLabel(result.appliedPeriod, locale),
    groups: result.moneyGroups.map((group) => ({
      currency: group.currency,
      inflow: formatMoney({ money: group.inflow, locale }),
      outflow: formatMoney({ money: group.outflow, locale }),
    })),
  });

type Pair<Type extends Widget["type"]> = Extract<
  DashboardWidgetView,
  { readonly widget: { readonly type: Type } }
>;

const presentWidget = (
  view: DashboardWidgetView,
  context: DashboardView["context"]
): DashboardSection =>
  Match.value(view).pipe(
    Match.when(
      { widget: { type: "spending-chart" } },
      ({ widget, result }: Pair<"spending-chart">) =>
        spendingSection(widget, result, context.locale)
    ),
    Match.when({ widget: { type: "budget-bar" } }, ({ widget, result }: Pair<"budget-bar">) =>
      budgetSection(widget, result, context.locale)
    ),
    Match.when(
      { widget: { type: "transaction-list" } },
      ({ widget, result }: Pair<"transaction-list">) => recentSection(widget, result, context)
    ),
    Match.when({ widget: { type: "custom-metric" } }, ({ widget, result }: Pair<"custom-metric">) =>
      metricSection(widget, result, context.locale)
    ),
    Match.exhaustive
  );

export const presentDashboard = (view: DashboardView): DashboardPresentation => ({
  title: view.title,
  calculatedAt: new Intl.DateTimeFormat(view.context.locale, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: view.context.timeZone,
  }).format(DateTime.toEpochMillis(view.context.calculatedAt)),
  sections: viewLeaves(view.layout).map((leaf) => presentWidget(leaf, view.context)),
});
