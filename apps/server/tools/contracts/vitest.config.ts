import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "~": fileURLToPath(new URL("../../src", import.meta.url)),
    },
  },
  test: {
    include: ["tools/contracts/**/*.test.ts"],
    setupFiles: [new URL("../../src/test-support/egress-guard.setup.ts", import.meta.url).pathname],
    clearMocks: true,
    environment: "node",
    pool: "forks",
  },
});
