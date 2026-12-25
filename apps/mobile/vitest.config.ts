import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": new URL("./src", import.meta.url).pathname,
      "~": new URL("../server/src", import.meta.url).pathname,
    },
  },
  test: {
    include: ["test/**/*.test.ts"],
    globalSetup: [
      new URL("../server/src/test-support/store-image-setup.test-fixture.ts", import.meta.url)
        .pathname,
    ],
    setupFiles: [
      new URL("../server/src/test-support/egress-guard.setup.ts", import.meta.url).pathname,
    ],
    maxWorkers: "100%",
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
