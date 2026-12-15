const estimatedSeconds = new Map(
  Object.entries({
    "src/transactions/transactions.adapter.test.ts": 185.03,
    "src/dashboard/user-store.adapter.test.ts": 74.94,
    "src/email-authentication/native-replacement.adapter.test.ts": 70.62,
    "src/categories/keyword-rules.adapter.test.ts": 63.02,
    "src/consent/browser.adapter.test.ts": 58.33,
    "src/email-authentication/native-login.adapter.test.ts": 56.22,
    "src/budgets/budgets.adapter.test.ts": 53.24,
    "src/queue/failure-isolation.adapter.test.ts": 46.26,
    "src/oauth-agents/native-grant.adapter.test.ts": 42.96,
    "src/transactions/user-store.adapter.test.ts": 39.23,
    "src/provider-authentication/microsoft.adapter.test.ts": 38.99,
    "src/agent/user-store.adapter.test.ts": 37.97,
    "src/core-http/browser-admission.adapter.test.ts": 37.83,
    "src/memory/memory.adapter.test.ts": 37.11,
    "src/ingestion/native-document.adapter.test.ts": 33.9,
    "src/connections/native-connections.adapter.test.ts": 33.32,
    "src/ingestion/native-email.adapter.test.ts": 33.17,
    "src/maintenance/monitoring-isolation.adapter.test.ts": 32.37,
    "src/email-authentication/native-redemption.adapter.test.ts": 31.58,
    "src/erasure/native-purge.adapter.test.ts": 28.95,
    "src/provider-authentication/native-provider.adapter.test.ts": 28.3,
    "src/provider-authentication/journey.adapter.test.ts": 27.73,
    "src/agent/native-turn-lifecycle.adapter.test.ts": 27.01,
    "src/oauth-agents/native-discovery.adapter.test.ts": 26.51,
    "src/dashboard/native-batches.adapter.test.ts": 26.3,
    "src/onboarding/consent-ingress.adapter.test.ts": 24.03,
    "src/subscription/native-enrollment.adapter.test.ts": 22.07,
    "src/ingestion/native-sample.adapter.test.ts": 21.36,
    "src/recurring/recurring.adapter.test.ts": 20.14,
    "src/budgets/user-store.adapter.test.ts": 19.54,
    "src/ingestion/native-statement-retention.adapter.test.ts": 19.41,
    "src/directory/bootstrap.adapter.test.ts": 18.96,
    "src/tokens/native-retention.adapter.test.ts": 18.81,
    "src/transactions/native-history-channels.adapter.test.ts": 17.94,
    "src/maintenance/watchdog-traversal.adapter.test.ts": 15.79,
    "src/canonical-operations/user-store.adapter.test.ts": 15.54,
    "src/ingestion/native-media.adapter.test.ts": 15.54,
    "src/recurring-plans/user-store.adapter.test.ts": 14.92,
    "src/erasure/native-admission.adapter.test.ts": 14.76,
    "src/erasure/native-custody.adapter.test.ts": 13.85,
    "src/insights/native-reminder-consent.adapter.test.ts": 12.86,
    "src/subscription/cancellation-recovery.adapter.test.ts": 12.47,
    "src/oauth-agents/native-allowance.adapter.test.ts": 12.23,
    "src/agent/native-whatsapp-provider.adapter.test.ts": 12.08,
    "src/subscription/native-enrollment-erasure.adapter.test.ts": 11.7,
    "src/tokens/native-authority.adapter.test.ts": 11.53,
    "src/memory/user-store.adapter.test.ts": 11.36,
    "src/recovery/native-rotation.adapter.test.ts": 11.21,
    "src/maintenance/watchdog.adapter.test.ts": 11.03,
    "src/subscription/cancellation-journey.adapter.test.ts": 10.95,
    "src/insights/native-reminder.adapter.test.ts": 10.82,
    "src/tokens/native-pairing.adapter.test.ts": 10.67,
    "src/runtime/sqlite/migrations.adapter.test.ts": 10.65,
    "src/subscription/native-callback.adapter.test.ts": 10.4,
    "src/whatsapp/native-callback.adapter.test.ts": 9.92,
    "src/categories/taxonomy.adapter.test.ts": 9.45,
    "src/oauth-agents/native-ingestion-confirmation.adapter.test.ts": 8.72,
    "src/insights/native-category-opportunity.adapter.test.ts": 8.71,
    "src/subscription/native-refund.adapter.test.ts": 8.56,
    "src/subscription/pricing.adapter.test.ts": 7.95,
    "src/provider-authentication/admission.adapter.test.ts": 6.83,
    "src/recovery/native-support.adapter.test.ts": 6.63,
    "src/insights/user-store.adapter.test.ts": 6.33,
    "src/core-http/native-listings.adapter.test.ts": 6.3,
    "src/ingestion/native-review.adapter.test.ts": 6.16,
    "src/web-authentication/bound-user.adapter.test.ts": 5.96,
    "src/audit/native-retention.adapter.test.ts": 5.25,
    "src/agent/native-compaction.adapter.test.ts": 5.24,
    "src/oauth-agents/native-connections.adapter.test.ts": 5.06,
    "src/recovery/native-retention.adapter.test.ts": 5.03,
    "src/ingestion/native-review-authority.adapter.test.ts": 4.63,
    "src/maintenance/lifetime-registry.adapter.test.ts": 4.51,
    "src/budgets/native-thresholds.adapter.test.ts": 4.36,
    "src/identity/whatsapp-replacement.adapter.test.ts": 4.34,
    "src/ingestion/native-ingestion-batch.adapter.test.ts": 4.11,
    "src/transactions/native-privacy.adapter.test.ts": 3.84,
    "src/storage-bootstrap/transaction.adapter.test.ts": 3.72,
    "src/directory/pairing-isolation.adapter.test.ts": 3.57,
    "src/consent/native-browser.adapter.test.ts": 3.56,
    "src/maintenance/core-schedule.adapter.test.ts": 3.4,
    "src/core-http/native-initial-consent.adapter.test.ts": 3.39,
    "src/core-http/internal/session-clock.adapter.test.ts": 3.26,
    "src/identity/preferences.adapter.test.ts": 3.17,
    "src/ingestion/native-forwarding.adapter.test.ts": 2.48,
    "src/queue/native-recovery.adapter.test.ts": 1.99,
    "src/documents/document-parsing-limits.adapter.test.ts": 1.81,
    "src/bancolombia-authentication/grant-cleanup.adapter.test.ts": 1.67,
    "src/recovery/support-recovery.adapter.test.ts": 1.43,
    "src/bancolombia-authentication/token-lifecycle.adapter.test.ts": 0.91,
    "src/ai/openai-conformance-worker.adapter.test.ts": 0.8,
    "src/runtime/sqlite/capacity.adapter.test.ts": 0.75,
    "src/bancolombia-authentication/authorization.adapter.test.ts": 0.61,
    "src/bancolombia-authentication/authentication.adapter.test.ts": 0.5,
    "src/documents/durable-parser-proof-worker.adapter.test.ts": 0.47,
    "src/ai/adversarial-evaluation.adapter.test.ts": 0.41,
    "src/core-http/core-http-runtime.adapter.test.ts": 0.4,
    "src/provider-authentication/transport-runtime.adapter.test.ts": 0.36,
    "src/subscription/internal/wompi-client.adapter.test.ts": 0.35,
    "src/runtime/telemetry.adapter.test.ts": 0.32,
    "src/bancolombia-authentication/activation.adapter.test.ts": 0.23,
    "src/cli-distribution/cli-distribution.adapter.test.ts": 0.2,
    "src/ingestion/statement-review-budget.adapter.test.ts": 0.15,
    "src/subscription/internal/wompi-billing-client.adapter.test.ts": 0.15,
    "src/documents/document-parsing-worker.adapter.test.ts": 0.14,
    "src/documents/document-extraction-worker.adapter.test.ts": 0.12,
    "src/workers/public-worker-mcp.adapter.test.ts": 0.12,
    "src/budgets/workspace-encoding.adapter.test.ts": 0.08,
    "src/workers/public-worker-hosted-recovery.adapter.test.ts": 0.07,
    "src/bancolombia-sandbox/bancolombia-sandbox.adapter.test.ts": 0.06,
    "src/outbound-http/outbound-http-runtime.adapter.test.ts": 0.06,
    "src/workers/public-worker-browser-entry.adapter.test.ts": 0.06,
    "src/workers/public-worker-cancellation.adapter.test.ts": 0.06,
    "src/anonymous-admission/anonymous-admission.adapter.test.ts": 0.05,
    "src/http/request-body.adapter.test.ts": 0.05,
    "src/maintenance/schedule.adapter.test.ts": 0.05,
    "src/workers/public-worker-telemetry.adapter.test.ts": 0.05,
    "src/subscription/daviplata-sandbox.adapter.test.ts": 0.05,
    "src/subscription/wompi-event.adapter.test.ts": 0.05,
    "src/budgets/budget-row.adapter.test.ts": 0.04,
    "src/workers/public-worker-erasure.adapter.test.ts": 0.04,
    "src/agent/internal/exit-on-abort.adapter.test.ts": 0.03,
    "src/bancolombia-authentication/bancolombia-authentication-runtime.adapter.test.ts": 0.03,
    "src/ingestion/forwarded-email-delivery.adapter.test.ts": 0.03,
    "src/mcp/internal/native-reader.adapter.test.ts": 0.03,
    "src/runtime/application-observation/application-observation.adapter.test.ts": 0.03,
    "src/subscription/internal/billing-rules.adapter.test.ts": 0.03,
    "src/agent/working-context.adapter.test.ts": 0.02,
    "src/queue/queue-runtime.adapter.test.ts": 0.02,
    "src/runtime/operational-health/canary.adapter.test.ts": 0.02,
    "src/runtime/operational-health/core-rejection.adapter.test.ts": 0.02,
    "src/secret-material/secret-material.adapter.test.ts": 0.02,
    "src/transactions/internal/recovery-alarm.adapter.test.ts": 0.02,
    "src/canonical-admission/response-timing.adapter.test.ts": 0.01,
    "src/mcp/native-catalog.adapter.test.ts": 0.01,
    "src/runtime/operational-health/alerts.adapter.test.ts": 0.01,
    "src/canonical-admission/upgrade-refusal.adapter.test.ts": 0.01,
    "src/notices/native-notice-channels.adapter.test.ts": 0.01,
    "src/notices/native-notice-journey.adapter.test.ts": 0.01,
    "src/notices/native-notice-review.adapter.test.ts": 0.01,
    "src/notices/native-notice-warnings.adapter.test.ts": 0.01,
    "src/notices/native-notices.adapter.test.ts": 0.01,
    "src/oauth-agents/native-approval.adapter.test.ts": 0.01,
    "src/oauth-agents/native-confirmation-policy.adapter.test.ts": 0.01,
    "src/oauth-agents/native-email-setup.adapter.test.ts": 0.01,
    "src/oauth-agents/native-onboarding.adapter.test.ts": 0.01,
    "src/oauth-agents/native-review-signup.adapter.test.ts": 0.01,
    "src/oauth-agents/native-upgrade-destination.adapter.test.ts": 0.01,
    "src/user-store/recover-user-work.adapter.test.ts": 0.01,
    "tools/cloudflare/test-shards.test.ts": 0.01,
    "src/whatsapp/webhook-abort.adapter.test.ts": 0.01,
    "src/whatsapp/webhook-body.adapter.test.ts": 0.01,
  })
);

export const cloudflareTestShards = ({
  files,
  count,
}: Readonly<{
  files: ReadonlyArray<string>;
  count: number;
}>): ReadonlyArray<ReadonlyArray<string>> => {
  if (!Number.isInteger(count) || count < 1) throw new Error("Shard count must be positive");

  const duration = (file: string): number => estimatedSeconds.get(file.replaceAll("\\", "/")) ?? 1;

  const shards = Array.from({ length: count }, () => {
    const shardFiles: string[] = [];

    return { files: shardFiles, seconds: 0 };
  });

  const ordered = [...files].sort((left, right) => {
    const difference = duration(right) - duration(left);

    if (difference !== 0) return difference;

    if (left < right) return -1;

    return left > right ? 1 : 0;
  });

  for (const file of ordered) {
    const lightest = shards.reduce((selected, shard) =>
      shard.seconds < selected.seconds ? shard : selected
    );

    lightest.files.push(file);
    lightest.seconds += duration(file);
  }

  return shards.map((shard) => shard.files);
};
