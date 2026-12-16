import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import {
  PURE_COVERAGE_EXCLUDE,
  PURE_COVERAGE_INCLUDE,
  PURE_TEST_INCLUDE,
} from "./source-scope.mjs";

export default defineConfig({
  resolve: {
    alias: {
      "~": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    name: "pure",
    setupFiles: ["./src/test-support/egress-guard.setup.ts"],
    include: [...PURE_TEST_INCLUDE],
    clearMocks: true,
    environment: "node",
    pool: "forks",
    isolate: false,
    coverage: {
      provider: "istanbul",
      enabled: true,
      all: true,
      reportsDirectory: "coverage",
      reporter: ["text", "json"],
      include: [...PURE_COVERAGE_INCLUDE],
      exclude: [...PURE_COVERAGE_EXCLUDE],
      thresholds: {
        lines: 90,
      },
    },
  },
});
