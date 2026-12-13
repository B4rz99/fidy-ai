import { type DashboardDocument, type LayoutNode, type Widget } from "~/core/dashboard/contract";
import { type DateTime, Effect, Option } from "effect";

import { calculateBudgetStatus } from "~/core/budgets/operations";
import {
  projectAggregateBudgetSpent,
  projectAggregateChart,
  projectAggregateMetric,
  resolveDashboardPeriod,
} from "~/core/dashboard/operations";

import {
  type DashboardFacts,
  type DashboardSummary,
  DashboardUnavailable,
  type DashboardView,
  type DashboardWidgetView,
} from "~/shell/dashboard/contract";

type ChartWidget = Extract<Widget, { type: "spending-chart" }>;

type MetricWidget = Extract<Widget, { type: "custom-metric" }>;

type ResultOf<Type extends Widget["type"]> = Extract<
  DashboardWidgetView,
  { readonly widget: { readonly type: Type } }
>["result"];

const chartResult = (
  widget: ChartWidget,
  facts: DashboardFacts,
  now: DateTime.Utc
): Effect.Effect<ResultOf<"spending-chart">, DashboardUnavailable> =>
  Effect.gen(function* () {
    const period = resolveDashboardPeriod({
      now,
      period: widget.period,
      timeZone: facts.context.timeZone,
    });

    const ranges = facts.groups.get(widget.id);

    if (ranges === undefined) return yield* new DashboardUnavailable({ cause: undefined });

    const buckets = projectAggregateChart({
      widget,
      ranges,
      lookupCategory: (id) => Option.fromUndefinedOr(facts.categories.get(id)),
    });

    if (Option.isNone(buckets)) return yield* new DashboardUnavailable({ cause: undefined });

    return { appliedPeriod: period, buckets: buckets.value };
  });

const renderChart = (
  widget: ChartWidget,
  facts: DashboardFacts,
  now: DateTime.Utc
): Effect.Effect<DashboardWidgetView, DashboardUnavailable> =>
  Effect.map(chartResult(widget, facts, now), (result) => ({ widget, result }));

const renderList = (
  widget: Extract<Widget, { type: "transaction-list" }>,
  facts: DashboardFacts
): Effect.Effect<DashboardWidgetView, DashboardUnavailable> =>
  Effect.gen(function* () {
    const rows = facts.lists.get(widget.id);

    if (rows === undefined) return yield* new DashboardUnavailable({ cause: undefined });

    return {
      widget,
      result: {
        transactions: rows.map(({ transaction, category }) => ({
          id: transaction.id,
          money: transaction.money,
          counterparty: transaction.counterparty,
          direction: transaction.direction,
          category,
          occurredAt: transaction.occurredAt,
        })),
      },
    };
  });

const metricResult = (
  widget: MetricWidget,
  facts: DashboardFacts,
  now: DateTime.Utc
): Effect.Effect<ResultOf<"custom-metric">, DashboardUnavailable> =>
  Effect.gen(function* () {
    const period = resolveDashboardPeriod({
      now,
      period: widget.period,
      timeZone: facts.context.timeZone,
    });

    const ranges = facts.groups.get(widget.id);

    if (ranges === undefined) return yield* new DashboardUnavailable({ cause: undefined });

    return { appliedPeriod: period, moneyGroups: projectAggregateMetric(widget, ranges) };
  });

const renderMetric = (
  widget: MetricWidget,
  facts: DashboardFacts,
  now: DateTime.Utc
): Effect.Effect<DashboardWidgetView, DashboardUnavailable> =>
  Effect.map(metricResult(widget, facts, now), (result) => ({ widget, result }));

const renderBudget = (
  widget: Extract<Widget, { type: "budget-bar" }>,
  facts: DashboardFacts,
  now: DateTime.Utc
): Effect.Effect<DashboardWidgetView, DashboardUnavailable> =>
  Effect.gen(function* () {
    const zone = facts.context.timeZone;
    const period = resolveDashboardPeriod({ now, period: "this-month", timeZone: zone });
    const category = facts.categories.get(widget.categoryId);

    if (category === undefined) return yield* new DashboardUnavailable({ cause: undefined });

    const budget = facts.budgets.find(
      (entry) => entry.categoryId === widget.categoryId && entry.cap.currency === widget.currency
    );

    if (budget === undefined) {
      return {
        widget,
        result: {
          availability: "missing-budget" as const,
          appliedPeriod: period,
          category,
          currency: widget.currency,
        },
      };
    }

    const ranges = facts.groups.get(widget.id);

    if (ranges === undefined) return yield* new DashboardUnavailable({ cause: undefined });
    const spent = projectAggregateBudgetSpent(widget, ranges);

    const calculated = yield* calculateBudgetStatus({
      budget,
      spent,
      period: { from: period.from, to: period.toExclusive, timeZone: zone },
    }).pipe(Effect.mapError((cause) => new DashboardUnavailable({ cause })));

    let status: Extract<
      Extract<DashboardWidgetView, { widget: Extract<Widget, { type: "budget-bar" }> }>["result"],
      { availability: "available" }
    >["status"];

    if (calculated.type === "under") status = { type: "under", remaining: calculated.remaining };
    else if (calculated.type === "over") status = { type: "over", overBy: calculated.overBy };
    else status = { type: "reached" };

    return {
      widget,
      result: {
        availability: "available" as const,
        appliedPeriod: period,
        category,
        currency: widget.currency,
        cap: budget.cap,
        spent,
        status,
      },
    };
  });

const renderWidget = (
  widget: Widget,
  facts: DashboardFacts,
  now: DateTime.Utc
): Effect.Effect<DashboardWidgetView, DashboardUnavailable> =>
  Effect.gen(function* () {
    switch (widget.type) {
      case "transaction-list":
        return yield* renderList(widget, facts);
      case "spending-chart":
        return yield* renderChart(widget, facts, now);
      case "custom-metric":
        return yield* renderMetric(widget, facts, now);
      case "budget-bar":
        return yield* renderBudget(widget, facts, now);
    }
  });

export const renderDashboardView = ({
  document,
  facts,
  now,
}: Readonly<{
  document: DashboardDocument;
  facts: DashboardFacts;
  now: DateTime.Utc;
}>): Effect.Effect<DashboardView, DashboardUnavailable> => {
  const render = (node: LayoutNode): Effect.Effect<DashboardView["layout"], DashboardUnavailable> =>
    node.kind === "leaf"
      ? renderWidget(node.widget, facts, now).pipe(
          Effect.map((widget) => ({ kind: "leaf" as const, widget }))
        )
      : Effect.forEach(node.children, (child) =>
          render(child.node).pipe(
            Effect.map((rendered) => ({ weight: child.weight, node: rendered }))
          )
        ).pipe(
          Effect.flatMap(([first, second, ...rest]) =>
            second === undefined
              ? Effect.die(new Error("A split layout node renders at least two children"))
              : Effect.succeed({
                  kind: "split" as const,
                  axis: node.axis,
                  children: [first, second, ...rest],
                })
          )
        );

  return render(document.layout).pipe(
    Effect.map((layout) => ({
      title: document.title,
      layout,
      context: {
        serviceMarket: facts.context.serviceMarket,
        locale: facts.context.locale,
        timeZone: facts.context.timeZone,
        calculatedAt: now,
      },
    }))
  );
};

export const renderDashboardSummary = ({
  spending,
  totals,
  facts,
  now,
}: Readonly<{
  spending: ChartWidget;
  totals: MetricWidget;
  facts: DashboardFacts;
  now: DateTime.Utc;
}>): Effect.Effect<DashboardSummary, DashboardUnavailable> =>
  Effect.all({
    spending: chartResult(spending, facts, now),
    totals: metricResult(totals, facts, now),
  }).pipe(
    Effect.map((results) => ({
      ...results,
      context: {
        serviceMarket: facts.context.serviceMarket,
        locale: facts.context.locale,
        timeZone: facts.context.timeZone,
        calculatedAt: now,
      },
    }))
  );
