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
