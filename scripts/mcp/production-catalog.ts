import { Effect, Schema } from "effect";
import { encodeJson, readJson, requireCheck } from "./production-fixture";
import type { NativeHost } from "./production-native";

const expectedReadWriteTools = [
  "budgets.createBudget",
  "budgets.deleteBudget",
  "budgets.getBudget",
  "budgets.getBudgetStatus",
  "budgets.listBudgets",
  "budgets.updateBudget",
  "categories.createKeywordRule",
  "categories.deleteKeywordRule",
  "categories.listCategories",
  "categories.listKeywordRules",
  "categories.updateKeywordRule",
  "connections.connectInstitution",
  "connections.getConnection",
  "connections.listAccounts",
  "connections.listConnections",
  "connections.listInstitutions",
  "dashboard.getDashboard",
  "dashboard.getDashboardView",
  "dashboard.listDashboardCatalog",
  "ingestion.abandonStatementSubmission",
  "ingestion.applyReviewEdit",
  "ingestion.enableEmailForwarding",
  "ingestion.getEmailForwarding",
  "ingestion.getReviewItem",
  "ingestion.getReviewWorkspace",
  "ingestion.getStatementSubmission",
  "ingestion.listNeedsReviewItems",
  "ingestion.resolveNeedsReviewItem",
  "ingestion.skipNeedsReviewItem",
  "insights.dismissInsight",
  "insights.getRecurringDigestReport",
  "insights.getReminderSchedule",
  "insights.listPendingInsights",
  "insights.markInsightDelivered",
  "insights.markInsightRead",
  "insights.updateReminderSchedule",
  "memory.forget",
  "memory.recall",
  "memory.remember",
  "memory.revise",
  "notices.listNotices",
  "onboarding.getOnboarding",
  "operations.executeAtomicBatch",
  "quota.getQuota",
  "recurring.listRecurringSeries",
  "recurringPlans.applyRecurringEdit",
  "recurringPlans.getRecurringWorkspace",
  "subscription.cancelSubscription",
  "subscription.getSubscriptionStatus",
  "subscription.getUpgradeUrl",
  "subscription.listSubscriptionOffers",
  "transactions.createTransaction",
  "transactions.deleteTransaction",
  "transactions.getTransaction",
  "transactions.linkTransactions",
  "transactions.listTransactions",
  "transactions.searchTransactions",
  "transactions.unlinkTransactions",
  "transactions.updateTransaction",
  "transactions.updateTransactions",
];

const excludedOperations = [
  "dashboard.initializeDashboard",
  "dashboard.applyDashboardEdit",
  "browserLogin.approvePairing",
  "emailAuthentication.completeEmailReplacement",
  "emailAuthentication.requestEmailReplacement",
  "pats.approvePATPairing",
  "pats.createManualPAT",
  "pats.inspectPATPairing",
  "pats.listPATs",
  "pats.revokeAllPATs",
  "pats.revokePAT",
  "recovery.rotateBackupRecoveryCode",
];

const NamedTool = Schema.Struct({
  name: Schema.String,
  input_schema: Schema.optionalKey(Schema.Unknown),
  parameters: Schema.optionalKey(Schema.Unknown),
  tools: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        parameters: Schema.optionalKey(Schema.Unknown),
      })
    )
  ),
});

const CodexCatalog = Schema.Array(
  Schema.Union([NamedTool, Schema.Struct({ type: Schema.Literal("web_search") })])
);

const ClaudeCatalog = Schema.Array(NamedTool);

export const validateCatalog = Effect.fn(function* (root: string, host: NativeHost) {
  const tools =
    host === "claude"
      ? yield* readJson(ClaudeCatalog, `${root}/${host}-catalog-private.json`)
      : ((yield* readJson(CodexCatalog, `${root}/${host}-catalog-private.json`))
          .filter(Schema.is(NamedTool))
          .find((tool) => tool.name === "mcp__fidy")?.tools ?? []);

  const names = tools.map((tool) => tool.name.replace(/^mcp__fidy__/u, "")).sort();
  const expected = expectedReadWriteTools.map((name) => name.replaceAll(".", "_")).sort();
  yield* requireCheck(
    encodeJson(names) === encodeJson(expected),
    "Native restricted catalog did not match the permission contract"
  );

  const schemas = encodeJson(
    tools.map((tool) => ("input_schema" in tool ? tool.input_schema : tool.parameters))
  );

  yield* requireCheck(
    excludedOperations.every((name) => !schemas.includes(`"${name}"`)),
    "Unauthorized operation identifier leaked into native input schemas"
  );
});
