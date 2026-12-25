import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "~": new URL("../apps/server/src", import.meta.url).pathname } },
  test: {
    isolate: false,
    include: ["scripts/**/*.test.ts"],
    setupFiles: [
      new URL("../apps/server/src/test-support/egress-guard.setup.ts", import.meta.url).pathname,
    ],
    environment: "node",
    testTimeout: 15_000,
  },
});
