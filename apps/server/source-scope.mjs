import { files as SHELL_ORIGIN_COVERAGE } from "./coverage-scope.generated.mjs";

export const PURE_SRC = ["src/**/*.pure.ts"];

export const DECLARATIONS_SRC = ["src/**/declarations.ts"];

export const PURE_COVERAGE_INCLUDE = [...PURE_SRC];

export const UNIT_COVERAGE_INCLUDE = [...PURE_SRC, ...DECLARATIONS_SRC, ...SHELL_ORIGIN_COVERAGE];

export const PURE_TEST_INCLUDE = ["src/**/*.pure.test.ts"];

export const SERVER_UNIT_TEST_EXCLUDE = ["src/**/*.pure.test.ts", "src/**/*.adapter.test.ts"];

export const PURE_COVERAGE_EXCLUDE = ["**/*.test.ts"];

export const UNIT_COVERAGE_EXCLUDE = [
  ...PURE_COVERAGE_EXCLUDE,
  "src/test-support/**",
  "**/*.test-fixture.ts",
];
