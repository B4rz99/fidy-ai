import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "~": new URL("../server/src", import.meta.url).pathname } },
  test: {
    isolate: false,
    include: ["test/**/*.test.ts"],
    setupFiles: [
      new URL("../server/src/test-support/egress-guard.setup.ts", import.meta.url).pathname,
    ],
  },
});
