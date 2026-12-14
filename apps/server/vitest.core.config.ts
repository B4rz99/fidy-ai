import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { CORE_COVERAGE_INCLUDE, CORE_EXCLUDE, PURE_TEST_INCLUDE } from "./source-scope.mjs";

export default defineConfig({
  resolve: {
    alias: {
      "~": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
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
      include: [...CORE_COVERAGE_INCLUDE],
      exclude: [...CORE_EXCLUDE],
      thresholds: {
        lines: 90,
      },
    },
  },
});
