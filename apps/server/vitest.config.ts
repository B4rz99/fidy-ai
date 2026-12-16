import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { SERVER_UNIT_TEST_EXCLUDE } from "./source-scope.mjs";

export default defineConfig({
  resolve: {
    alias: {
      "~": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    name: "unit",
    setupFiles: ["./src/test-support/egress-guard.setup.ts"],
    include: ["src/**/*.test.ts"],
    exclude: ["src/**/*.acceptance.test.ts", ...SERVER_UNIT_TEST_EXCLUDE],
    clearMocks: true,
    environment: "node",
    pool: "forks",
    fileParallelism: false,
    testTimeout: 15_000,
    hookTimeout: 30_000,
  },
});
