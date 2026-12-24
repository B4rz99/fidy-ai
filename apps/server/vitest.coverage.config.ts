import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { UNIT_COVERAGE_EXCLUDE, UNIT_COVERAGE_INCLUDE } from "./source-scope.mjs";

export default defineConfig({
  resolve: {
    alias: {
      "~": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    projects: ["./vitest.pure.config.ts", "./vitest.config.ts"],
    isolate: false,
    coverage: {
      provider: "istanbul",
      enabled: true,
      all: true,
      reportsDirectory: "coverage",
      reporter: ["text", "json"],
      include: [...UNIT_COVERAGE_INCLUDE],
      exclude: [...UNIT_COVERAGE_EXCLUDE],
      thresholds: {
        branches: 80,
        functions: 75,
        lines: 85,
        statements: 85,
        "src/**/*.pure.ts": {
          lines: 90,
        },
      },
    },
  },
});
