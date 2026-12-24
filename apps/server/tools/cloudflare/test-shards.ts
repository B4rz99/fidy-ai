const estimatedSeconds = new Map(
  Object.entries({
    "src/transactions/transactions.adapter.test.ts": 25.01,
    "src/maintenance/monitoring-isolation.adapter.test.ts": 17.24,
    "src/ingestion/native-email.adapter.test.ts": 16.78,
    "src/subscription/native-enrollment.adapter.test.ts": 16.7,
    "src/transactions/user-store.adapter.test.ts": 16.54,
    "src/maintenance/watchdog-traversal.adapter.test.ts": 15.83,
    "src/onboarding/whatsapp-connection.adapter.test.ts": 15.72,
    "src/runtime/sqlite/migrations.adapter.test.ts": 14.52,
    "src/subscription/cancellation-recovery.adapter.test.ts": 13.13,
    "src/agent/user-store.adapter.test.ts": 12.99,
    "src/recurring/recurring.adapter.test.ts": 11.92,
    "src/onboarding/onboarding-sequence.adapter.test.ts": 11.38,
    "src/email-authentication/native-replacement.adapter.test.ts": 10.16,
    "src/oauth-agents/native-grant.adapter.test.ts": 9.94,
    "src/ingestion/native-document.adapter.test.ts": 9.62,
    "src/dashboard/user-store.adapter.test.ts": 9.38,
    "src/onboarding/whatsapp-signup.adapter.test.ts": 9.01,
    "src/oauth-agents/native-discovery.adapter.test.ts": 8.6,
    "src/categories/taxonomy.adapter.test.ts": 8.55,
    "src/erasure/native-purge.adapter.test.ts": 8.35,
    "src/provider-authentication/native-provider.adapter.test.ts": 8.26,
    "src/subscription/pricing.adapter.test.ts": 8.26,
    "src/email-authentication/native-login.adapter.test.ts": 8.18,
    "src/connections/native-connections.adapter.test.ts": 8.15,
    "src/recurring-plans/user-store.adapter.test.ts": 7.51,
    "src/ingestion/automatic-forwarding.adapter.test.ts": 7.21,
    "src/categories/keyword-rules.adapter.test.ts": 6.84,
    "src/erasure/native-custody.adapter.test.ts": 6.34,
    "src/insights/native-reminder-consent.adapter.test.ts": 5.92,
    "src/email-authentication/native-redemption.adapter.test.ts": 5.82,
    "src/ingestion/manual-forward-replies.adapter.test.ts": 5.46,
    "src/provider-authentication/microsoft.adapter.test.ts": 5.22,
    "src/onboarding/provider-linking.adapter.test.ts": 5.2,
    "src/provider-authentication/apple.adapter.test.ts": 5.17,
    "src/budgets/budgets.adapter.test.ts": 5.12,
    "src/onboarding/consent-ingress.adapter.test.ts": 5.04,
    "src/core-http/browser-admission.adapter.test.ts": 4.81,
    "src/tokens/native-retention.adapter.test.ts": 4.75,
    "src/subscription/beta-operator.adapter.test.ts": 4.67,
    "src/ingestion/native-statement-retention.adapter.test.ts": 4.62,
    "src/agent/native-turn-lifecycle.adapter.test.ts": 4.48,
    "src/subscription/native-callback.adapter.test.ts": 4.28,
    "src/memory/memory.adapter.test.ts": 4.21,
    "src/provider-authentication/journey.adapter.test.ts": 4.16,
    "src/maintenance/watchdog.adapter.test.ts": 4.05,
    "src/agent/native-whatsapp-provider.adapter.test.ts": 4,
    "src/transactions/native-history-channels.adapter.test.ts": 3.95,
    "src/ingestion/native-media.adapter.test.ts": 3.93,
    "src/web-session/app-bearer.adapter.test.ts": 3.85,
    "src/oauth-agents/native-ingestion-confirmation.adapter.test.ts": 3.78,
    "src/subscription/native-enrollment-erasure.adapter.test.ts": 3.78,
    "src/oauth-agents/native-allowance.adapter.test.ts": 3.77,
    "src/whatsapp/native-callback.adapter.test.ts": 3.75,
    "src/queue/failure-isolation.adapter.test.ts": 3.63,
    "src/tokens/native-pairing.adapter.test.ts": 3.63,
    "src/maintenance/user-recovery.adapter.test.ts": 3.48,
    "src/consent/browser.adapter.test.ts": 3.42,
    "src/maintenance/watchdog-cancellation.adapter.test.ts": 3.41,
    "src/directory/bootstrap.adapter.test.ts": 3.4,
    "src/agent/native-compaction.adapter.test.ts": 3.13,
    "src/oauth-agents/native-connections.adapter.test.ts": 3.13,
    "src/budgets/user-store.adapter.test.ts": 3.04,
    "src/maintenance/directory-recovery.adapter.test.ts": 3.04,
    "src/insights/native-reminder.adapter.test.ts": 2.97,
    "src/audit/native-retention.adapter.test.ts": 2.94,
    "src/erasure/no-charge-sealing.adapter.test.ts": 2.94,
    "src/recovery/native-support.adapter.test.ts": 2.82,
    "src/insights/native-category-opportunity.adapter.test.ts": 2.81,
    "src/recovery/native-retention.adapter.test.ts": 2.75,
    "src/memory/user-store.adapter.test.ts": 2.55,
    "src/canonical-operations/user-store.adapter.test.ts": 2.49,
    "src/directory/pairing-isolation.adapter.test.ts": 2.48,
    "src/tokens/native-authority.adapter.test.ts": 2.48,
    "src/insights/user-store.adapter.test.ts": 2.18,
    "src/identity/whatsapp-replacement.adapter.test.ts": 2.1,
    "src/queue/native-recovery.adapter.test.ts": 2.09,
    "src/provider-authentication/admission.adapter.test.ts": 2.07,
    "src/transactions/native-privacy.adapter.test.ts": 2.07,
    "src/core-http/internal/session-clock.adapter.test.ts": 2.04,
    "src/categories/keyword-rule-suggestions.adapter.test.ts": 1.92,
    "src/consent/native-browser.adapter.test.ts": 1.91,
    "src/provider-authentication/app-provider.adapter.test.ts": 1.88,
    "src/subscription/native-pro-grants.adapter.test.ts": 1.88,
    "src/documents/document-parsing-limits.adapter.test.ts": 1.86,
    "src/maintenance/lifetime-registry.adapter.test.ts": 1.63,
    "src/dashboard/native-batches.adapter.test.ts": 1.53,
    "src/oauth-agents/native-registration.adapter.test.ts": 1.45,
    "src/storage-bootstrap/transaction.adapter.test.ts": 1.44,
    "src/oauth-agents/native-admission.adapter.test.ts": 1.43,
    "src/erasure/native-admission.adapter.test.ts": 1.42,
    "src/recovery/native-rotation.adapter.test.ts": 1.34,
    "src/ingestion/native-sample.adapter.test.ts": 1.33,
    "src/ai/openai-conformance-worker.adapter.test.ts": 1.32,
    "src/bancolombia-authentication/grant-cleanup.adapter.test.ts": 1.22,
    "src/onboarding/whatsapp-link-request.adapter.test.ts": 1.19,
    "src/subscription/cancellation-journey.adapter.test.ts": 1.07,
    "src/bancolombia-authentication/authentication.adapter.test.ts": 0.93,
    "src/recovery/support-recovery.adapter.test.ts": 0.91,
    "src/subscription/native-refund.adapter.test.ts": 0.83,
    "src/web-authentication/bound-user.adapter.test.ts": 0.76,
    "src/ingestion/native-review.adapter.test.ts": 0.74,
    "src/bancolombia-authentication/token-lifecycle.adapter.test.ts": 0.68,
    "src/core-http/core-http-runtime.adapter.test.ts": 0.68,
    "src/ingestion/native-review-authority.adapter.test.ts": 0.64,
    "src/core-http/native-listings.adapter.test.ts": 0.61,
    "src/bancolombia-authentication/authorization.adapter.test.ts": 0.6,
    "src/runtime/sqlite/capacity.adapter.test.ts": 0.6,
    "src/documents/durable-parser-proof-worker.adapter.test.ts": 0.59,
    "src/runtime/egress-guard.adapter.test.ts": 0.52,
    "src/ingestion/native-ingestion-batch.adapter.test.ts": 0.44,
    "src/budgets/native-thresholds.adapter.test.ts": 0.37,
    "src/ai/adversarial-evaluation.adapter.test.ts": 0.35,
    "src/core-http/native-initial-consent.adapter.test.ts": 0.31,
    "src/identity/preferences.adapter.test.ts": 0.29,
    "src/provider-authentication/transport-runtime.adapter.test.ts": 0.29,
    "src/bancolombia-authentication/activation.adapter.test.ts": 0.25,
    "src/ingestion/native-forwarding.adapter.test.ts": 0.24,
    "src/runtime/telemetry.adapter.test.ts": 0.22,
    "src/maintenance/core-schedule.adapter.test.ts": 0.2,
    "src/subscription/internal/wompi-client.adapter.test.ts": 0.19,
    "src/cli-distribution/cli-distribution.adapter.test.ts": 0.15,
    "src/documents/document-parsing-worker.adapter.test.ts": 0.11,
    "src/subscription/internal/wompi-billing-client.adapter.test.ts": 0.1,
    "src/oauth-agents/native-lease-source.adapter.test.ts": 0.09,
    "src/ingestion/statement-review-budget.adapter.test.ts": 0.08,
    "src/workers/public-worker-mcp.adapter.test.ts": 0.08,
    "src/subscription/wompi-event.adapter.test.ts": 0.05,
    "src/documents/document-extraction-worker.adapter.test.ts": 0.03,
    "src/http/request-body.adapter.test.ts": 0.03,
    "src/subscription/daviplata-sandbox.adapter.test.ts": 0.03,
    "tools/cloudflare/test-shards.test.ts": 0.03,
    "src/bancolombia-authentication/bancolombia-authentication-runtime.adapter.test.ts": 0.02,
    "src/budgets/workspace-encoding.adapter.test.ts": 0.02,
    "src/outbound-http/outbound-http-runtime.adapter.test.ts": 0.02,
    "src/subscription/internal/billing-rules.adapter.test.ts": 0.02,
    "src/workers/public-worker-erasure.adapter.test.ts": 0.02,
    "src/workers/public-worker-hosted-recovery.adapter.test.ts": 0.02,
    "src/workers/public-worker-refund-origin.adapter.test.ts": 0.02,
    "src/workers/public-worker-telemetry.adapter.test.ts": 0.02,
    "src/anonymous-admission/anonymous-admission.adapter.test.ts": 0.01,
    "src/bancolombia-sandbox/bancolombia-sandbox.adapter.test.ts": 0.01,
    "src/budgets/budget-row.adapter.test.ts": 0.01,
    "src/ingestion/forwarded-email-delivery.adapter.test.ts": 0.01,
    "src/maintenance/schedule.adapter.test.ts": 0.01,
    "src/mcp/native-catalog.adapter.test.ts": 0.01,
    "src/runtime/application-observation/application-observation.adapter.test.ts": 0.01,
    "src/runtime/operational-health/alerts.adapter.test.ts": 0.01,
    "src/runtime/operational-health/canary.adapter.test.ts": 0.01,
    "src/runtime/operational-health/core-rejection.adapter.test.ts": 0.01,
    "src/secret-material/secret-material.adapter.test.ts": 0.01,
    "src/transactions/internal/recovery-alarm.adapter.test.ts": 0.01,
    "src/whatsapp/webhook-abort.adapter.test.ts": 0.01,
    "src/workers/public-worker-browser-entry.adapter.test.ts": 0.01,
    "src/workers/public-worker-cancellation.adapter.test.ts": 0.01,
    "src/workers/public-worker-wompi.adapter.test.ts": 0.01,
    "src/agent/internal/exit-on-abort.adapter.test.ts": 0,
    "src/agent/working-context.adapter.test.ts": 0,
    "src/canonical-admission/response-timing.adapter.test.ts": 0,
    "src/mcp/internal/native-reader.adapter.test.ts": 0,
    "src/queue/delivery-latency.adapter.test.ts": 0,
    "src/queue/queue-runtime.adapter.test.ts": 0,
    "src/subscription/audience-distinctness.adapter.test.ts": 0,
    "src/whatsapp/webhook-body.adapter.test.ts": 0,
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
