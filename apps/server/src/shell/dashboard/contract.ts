import { Category, type CategoryId } from "~/core/categories/contract";
import {
  AppliedDashboardPeriod,
  BudgetBarWidget,
  CustomMetricWidget,
  DashboardCatalog,
  DashboardChartBucket,
  DashboardDocument,
  DashboardEdit,
  DashboardPeriod,
  DashboardQueryContext,
  DashboardTitle,
  type ProjectedRange,
  SpendingChartWidget,
  TransactionListWidget,
  makeLayoutNodeSchema,
} from "~/core/dashboard/contract";
import { type Budget, BudgetProgress } from "~/core/budgets/contract";
import type { UserContext } from "~/core/identity/contract";

import { type Brand, Data, Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import { Currency, MoneyGroups } from "~/core/_shared/money";
import { UtcTimestamp } from "~/core/_shared/time";

import { Transaction } from "~/core/transactions/contract";
import {
  NextOperations,
  NotFound,
  OperationResponse,
  ValidationFailed,
  omittedTag,
} from "~/shell/public-http/contract";
import { operationPolicy, userOwnedAgentScoped } from "~/shell/canonical-policy/contract";

const SpendingChartResult = Schema.Struct({
  appliedPeriod: AppliedDashboardPeriod,
  buckets: Schema.Array(DashboardChartBucket),
}).annotate({ identifier: "SpendingChartResult" });

const UncheckedAvailableBudgetResult = Schema.Struct({
  availability: Schema.Literal("available"),
  appliedPeriod: AppliedDashboardPeriod,
  category: Category,
  currency: Currency,
  ...BudgetProgress.fields,
});

const validBudgetCurrencies = Schema.makeFilter<typeof UncheckedAvailableBudgetResult.Type>(
  (data) => {
    if (data.cap.currency !== data.currency) {
      return { path: ["cap", "currency"], issue: "Expected the Budget Currency" };
    }

    if (data.spent.currency !== data.currency) {
      return { path: ["spent", "currency"], issue: "Expected the Budget Currency" };
    }

    if (data.status.type === "under" && data.status.remaining.currency !== data.currency) {
      return { path: ["status", "remaining", "currency"], issue: "Expected the Budget Currency" };
    }

    if (data.status.type === "over" && data.status.overBy.currency !== data.currency) {
      return { path: ["status", "overBy", "currency"], issue: "Expected the Budget Currency" };
    }

    if (!Schema.is(BudgetProgress)(data)) {
      return { path: ["status", "type"], issue: "Expected exact Budget progress" };
    }

    return undefined;
  }
);

const AvailableBudgetResult = UncheckedAvailableBudgetResult.check(validBudgetCurrencies);

const MissingBudgetResult = Schema.Struct({
  availability: Schema.Literal("missing-budget"),
  appliedPeriod: AppliedDashboardPeriod,
  category: Category,
  currency: Currency,
});

const BudgetBarResult = Schema.Union([AvailableBudgetResult, MissingBudgetResult]).annotate({
  identifier: "BudgetBarResult",
});

const DashboardTransaction = Schema.Struct({
  id: Transaction.fields.id,
  money: Transaction.fields.money,
  counterparty: Transaction.fields.counterparty,
  direction: Transaction.fields.direction,
  category: Category,
  occurredAt: Transaction.fields.occurredAt,
}).annotate({ identifier: "DashboardTransaction" });

const TransactionListResult = Schema.Struct({
  transactions: Schema.Array(DashboardTransaction),
}).annotate({ identifier: "TransactionListResult" });

const CustomMetricResult = Schema.Struct({
  appliedPeriod: AppliedDashboardPeriod,
  moneyGroups: MoneyGroups,
}).annotate({ identifier: "CustomMetricResult" });

export const DashboardWidgetView = Schema.Union([
  Schema.Struct({ widget: SpendingChartWidget, result: SpendingChartResult }),
  Schema.Struct({ widget: BudgetBarWidget, result: BudgetBarResult }),
  Schema.Struct({ widget: TransactionListWidget, result: TransactionListResult }),
  Schema.Struct({ widget: CustomMetricWidget, result: CustomMetricResult }),
]).annotate({ identifier: "DashboardWidgetView" });

export type DashboardWidgetView = typeof DashboardWidgetView.Type;

const DashboardViewLayout = makeLayoutNodeSchema({
  leaf: () => DashboardWidgetView,
  identifier: "DashboardViewLayout",
});

const DashboardViewContext = Schema.Struct({
  ...DashboardQueryContext.fields,
  calculatedAt: UtcTimestamp,
}).annotate({ identifier: "DashboardViewContext" });

export const DashboardView = Schema.Struct({
  title: DashboardTitle,
  context: DashboardViewContext,
  layout: DashboardViewLayout,
}).annotate({ identifier: "DashboardView" });

export type DashboardView = typeof DashboardView.Type;

export const DashboardSummary = Schema.Struct({
  context: DashboardViewContext,
  spending: SpendingChartResult,
  totals: CustomMetricResult,
}).annotate({ identifier: "DashboardSummary" });

export type DashboardSummary = typeof DashboardSummary.Type;

const DashboardEditFailures = [NotFound, ValidationFailed] as const;

export class DashboardUninitialized extends Schema.Error<
  DashboardUninitialized,
  Brand.Brand<"DashboardUninitialized">
>("DashboardUninitialized")(
  {
    ...omittedTag("DashboardUninitialized"),
    error: Schema.Struct({
      code: Schema.Literal("dashboard_uninitialized"),
      message: Schema.NonEmptyString,
    }),
    next: NextOperations,
  },
  { httpApiStatus: 404 }
) {}

export const GetDashboardCanonicalInput = Schema.Struct({});

export const DashboardViewQuery = Schema.Struct({
  period: Schema.optionalKey(DashboardPeriod),
}).annotate({ identifier: "DashboardViewQuery" });

export type DashboardViewQuery = typeof DashboardViewQuery.Type;

export const GetDashboardViewCanonicalInput = Schema.Struct({ query: DashboardViewQuery });

export const DashboardGroup = HttpApiGroup.make("dashboard")
  .add(
    HttpApiEndpoint.post("initializeDashboard", "/dashboard/initialize", {
      success: OperationResponse(DashboardDocument),
    })
      .annotate(
        OpenApi.Description,
        "Initialize your default four-Widget DashboardDocument before using it. If one already " +
          "exists, return it unchanged, preserving all edits; repeated calls never reset your Dashboard."
      )
      .annotateMerge(
        operationPolicy({
          access: userOwnedAgentScoped("dashboard"),
          requiredTier: "free",
          agentConfirmation: "not-required",
          kind: "mutation",
        })
      )
  )
  .add(
    HttpApiEndpoint.get("getDashboard", "/dashboard", {
      success: OperationResponse(DashboardDocument),
      error: DashboardUninitialized,
    })
      .annotate(
        OpenApi.Description,
        "Observe your complete DashboardDocument without changing it. If uninitialized, explicitly " +
          "invoke dashboard.initializeDashboard with Dashboard authority, then read again."
      )
      .annotateMerge(
        operationPolicy({
          access: userOwnedAgentScoped("read"),
          requiredTier: "free",
          agentConfirmation: "not-required",
          kind: "query",
        })
      )
  )
  .add(
    HttpApiEndpoint.get("getDashboardView", "/dashboard/view", {
      query: DashboardViewQuery,
      success: OperationResponse(DashboardView),
      error: DashboardUninitialized,
    })
      .annotate(
        OpenApi.Description,
        "Observe one complete enriched projection using current User context and exact facts " +
          "without changing domain state. An optional period projects every period-bound Widget " +
          "over that DashboardPeriod for this read only; the stored DashboardDocument is unchanged. If uninitialized, explicitly initialize your Dashboard, then read again."
      )
      .annotateMerge(
        operationPolicy({
          access: userOwnedAgentScoped("read"),
          requiredTier: "free",
          agentConfirmation: "not-required",
          kind: "query",
        })
      )
  )
  .add(
    HttpApiEndpoint.get("getDashboardSummary", "/dashboard/summary", {
      query: DashboardViewQuery,
      success: OperationResponse(DashboardSummary),
    })
      .annotate(
        OpenApi.Description,
        "Observe the fixed spending summary for one DashboardPeriod, independent of the stored " +
          "DashboardDocument: outflow by Category, and inflow and outflow per Currency. The " +
          "period defaults to this-month; no Dashboard initialization is needed."
      )
      .annotateMerge(
        operationPolicy({
          access: userOwnedAgentScoped("read"),
          requiredTier: "free",
          agentConfirmation: "not-required",
          kind: "query",
        })
      )
  )
  .add(
    HttpApiEndpoint.get("listDashboardCatalog", "/dashboard/catalog", {
      success: OperationResponse(DashboardCatalog),
    })
      .annotate(
        OpenApi.Description,
        "List the four valid direct-launch widget presets shared by the web UI and agents. " +
          "Choose a template, assign a fresh UUID as its WidgetId, then send it through " +
          "dashboard.applyDashboardEdit with add-widget."
      )
      .annotateMerge(
        operationPolicy({
          access: userOwnedAgentScoped("read"),
          requiredTier: "free",
          agentConfirmation: "not-required",
          kind: "query",
        })
      )
  )
  .add(
    HttpApiEndpoint.post("applyDashboardEdit", "/dashboard/edits", {
      payload: DashboardEdit,
      success: OperationResponse(DashboardDocument),
      error: DashboardEditFailures,
    })
      .annotate(
        OpenApi.Description,
        "Apply one DashboardEdit to the caller's latest locked document. Invalid edits and invalid " +
          "resulting documents leave the stored Dashboard unchanged."
      )
      .annotateMerge(
        operationPolicy({
          access: userOwnedAgentScoped("dashboard"),
          requiredTier: "free",
          agentConfirmation: "required",
          kind: "mutation",
        })
      )
  );

export class DashboardUnavailable extends Data.TaggedError("DashboardUnavailable")<{
  readonly cause: unknown;
}> {}

export type DashboardFacts = Readonly<{
  groups: ReadonlyMap<string, ReadonlyArray<ProjectedRange>>;
  lists: ReadonlyMap<
    string,
    ReadonlyArray<Readonly<{ transaction: Transaction; category: Category }>>
  >;
  budgets: ReadonlyArray<Budget>;
  categories: ReadonlyMap<string, Category>;
  context: UserContext;
}>;

export class DashboardCategoryNotFound extends Data.TaggedError("DashboardCategoryNotFound")<{
  readonly categoryId: CategoryId;
  readonly path: string;
}> {}

export type DashboardApiFailure = NotFound | ValidationFailed | DashboardUninitialized;
