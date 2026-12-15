export const CORE_SRC = ["src/core"];

export const SHELL_SRC = ["src/shell"];

export const SOURCE_SRC = [...CORE_SRC, ...SHELL_SRC];

export const PURE_SRC = ["src/**/*.pure.ts"];

export const DECLARATIONS_SRC = ["src/*/declarations.ts"];

export const SHELL_ORIGIN_SRC = [
  "src/dashboard/operations.ts",
  "src/dashboard/internal/presentation.ts",
  "src/transactions/operations.ts",
  "src/transactions/runtime.ts",
  "src/categories/operations.ts",
  "src/categories/internal/query.ts",
  "src/connections/runtime.ts",
  "src/ingestion/operations.ts",
  "src/ingestion/runtime.ts",
  "src/ingestion/internal/dkim-verification.ts",
  "src/ingestion/internal/email-interpretation/catalog.generated.ts",
  "src/ingestion/internal/email-interpretation/document.ts",
  "src/ingestion/internal/email-interpretation/format-definition.ts",
  "src/ingestion/internal/email-interpretation/format-support.ts",
  "src/ingestion/internal/email-interpretation/formats/bbva-card-purchase/format.ts",
  "src/ingestion/internal/email-interpretation/formats/bbva-pse/format.ts",
  "src/ingestion/internal/email-interpretation/formats/davibank-card/format.ts",
  "src/ingestion/internal/email-interpretation/formats/rappicard-purchase/format.ts",
  "src/ingestion/internal/email-interpretation/interpret.ts",
  "src/ingestion/internal/material.ts",
  "src/ingestion/internal/parser.ts",
  "src/ingestion/internal/whatsapp-media.ts",
  "src/ingestion/internal/xlsx-admission.ts",
  "src/ingestion/internal/xlsx-archive.ts",
  "src/access-tier/operations.ts",
  "src/audit/internal/contract.typecheck.test-fixture.ts",
  "src/audit/internal/pat-evidence.ts",
  "src/audit/internal/recording.ts",
  "src/audit/operations.ts",
  "src/audit/runtime.ts",
  "src/consent/internal/disclosure-base.ts",
  "src/consent/internal/pat-evidence.ts",
  "src/consent/internal/proactivity-disclosure.ts",
  "src/consent/internal/protected-actions.ts",
  "src/consent/internal/web-disclosure.ts",
  "src/consent/internal/weekly-disclosure.ts",
  "src/consent/internal/whatsapp-disclosure.ts",
  "src/consent/internal/whatsapp-grant.ts",
  "src/consent/operations.ts",
  "src/consent/runtime.ts",
  "src/erasure/operations.ts",
  "src/processing-consent/operations.ts",
  "src/processing-consent/runtime.ts",
  "src/pro-grants/operations.ts",
  "src/subscription/internal/queries.ts",
  "src/subscription/internal/query-sql.ts",
  "src/subscription/operations.ts",
  "src/subscription/runtime.ts",
  "src/authorization/runtime.ts",
  "src/email-authentication/internal/delivery.ts",
  "src/email-authentication/internal/pairing-subject.ts",
  "src/email-authentication/operations.ts",
  "src/email-authentication/runtime.ts",
  "src/identity/internal/user-query.ts",
  "src/identity/operations.ts",
  "src/oauth-agents/operations.ts",
  "src/tokens/internal/list-pats.ts",
  "src/tokens/operations.ts",
  "src/web-session/operations.ts",
  "src/hosted-inference/internal/adapter.ts",
  "src/hosted-inference/internal/authority.ts",
  "src/hosted-inference/internal/conformance.ts",
  "src/hosted-inference/internal/deep-freeze.ts",
  "src/hosted-inference/internal/inference.ts",
  "src/hosted-inference/internal/limits.ts",
  "src/hosted-inference/internal/openai.ts",
  "src/hosted-inference/internal/prompt.ts",
  "src/hosted-inference/internal/provider-schema.ts",
  "src/hosted-inference/operations.ts",
  "src/hosted-inference/runtime.ts",
  "src/memory/operations.ts",
  "src/memory/runtime.ts",
  "src/whatsapp/internal/insight-template.ts",
  "src/whatsapp/internal/kapso-client.ts",
  "src/whatsapp/internal/kapso-failure.ts",
  "src/whatsapp/internal/kapso-webhook.ts",
  "src/whatsapp/internal/notice-template.ts",
  "src/whatsapp/internal/proactivity-template.ts",
  "src/whatsapp/internal/weekly-question.ts",
  "src/whatsapp/operations.ts",
  "src/whatsapp/runtime.ts",
  "src/hosted-inference/inference-context.test-fixture.ts",
  "src/hosted-inference/inference-stub.test-fixture.ts",
];

export const CORE_COVERAGE_INCLUDE = [
  ...CORE_SRC.map((sourceDir) => `${sourceDir}/**/*.ts`),
  ...PURE_SRC,
];

export const SOURCE_COVERAGE_INCLUDE = [
  ...SOURCE_SRC.map((sourceDir) => `${sourceDir}/**/*.ts`),
  ...PURE_SRC,
  ...DECLARATIONS_SRC,
  ...SHELL_ORIGIN_SRC,
];

export const PURE_TEST_INCLUDE = ["test/core/**/*.test.ts", "src/**/*.pure.test.ts"];

export const SERVER_UNIT_TEST_EXCLUDE = ["src/**/*.pure.test.ts", "src/**/*.adapter.test.ts"];

export const CORE_EXCLUDE = ["**/*.test.ts"];

export const SOURCE_EXCLUDE = [
  ...CORE_EXCLUDE,
  "src/shell/testing/**",
  "src/test-support/**",
  "**/*.test-fixture.ts",
];
