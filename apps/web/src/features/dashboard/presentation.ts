import { BigDecimal } from "effect";
import type { CSSProperties } from "react";
import type { CanonicalSuccess } from "@/transport/client";

export type DashboardView = CanonicalSuccess<"dashboard.getDashboardView">["data"];

export type DashboardLayout = DashboardView["layout"];

export type DashboardWidgetView = Extract<DashboardLayout, { readonly kind: "leaf" }>["widget"];

export type DashboardWidget = DashboardWidgetView["widget"];

export type SpendingResult = Extract<DashboardWidgetView["result"], { readonly buckets: unknown }>;

export type SpendingCurrency = SpendingResult["buckets"][number]["moneyGroups"][number]["currency"];

export const spendingCurrencies = (data: SpendingResult): ReadonlyArray<SpendingCurrency> => {
  const currencies = new Set<SpendingCurrency>();

  for (const { moneyGroups } of data.buckets) {
    for (const { currency, outflow } of moneyGroups) {
      if (BigDecimal.isPositive(outflow.amount)) currencies.add(currency);
    }
  }

  return Array.from(currencies).sort();
};

export const responsiveSplitClass = (axis: "row" | "column"): string =>
  axis === "row" ? "flex-col md:flex-row" : "flex-col";

export const weightedChildStyle = (weight: number): CSSProperties => {
  const style: CSSProperties & { readonly "--dashboard-weight": number } = {
    "--dashboard-weight": weight,
  };

  return style;
};
