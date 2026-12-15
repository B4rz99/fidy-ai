import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import {
  SERVER_UNIT_TEST_EXCLUDE,
  UNIT_COVERAGE_EXCLUDE,
  UNIT_COVERAGE_INCLUDE,
} from "./source-scope.mjs";

export default defineConfig({
  resolve: {
    alias: {
      "~": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    include: ["src/**/*.test.ts"],
    exclude: ["src/**/*.acceptance.test.ts", ...SERVER_UNIT_TEST_EXCLUDE],
    clearMocks: true,
    environment: "node",
    pool: "forks",
    fileParallelism: false,
    testTimeout: 15_000,
    hookTimeout: 30_000,
    coverage: {
      provider: "istanbul",
      enabled: true,
      all: true,
      reporter: ["text"],
      include: [...UNIT_COVERAGE_INCLUDE],
      exclude: [...UNIT_COVERAGE_EXCLUDE],
      thresholds: {
        branches: 80,
        functions: 75,
        lines: 85,
        statements: 85,
      },
    },
  },
});
