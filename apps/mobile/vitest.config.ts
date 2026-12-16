import { defineConfig } from "vitest/config";
import { localServerVariable } from "./test/local-server";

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
      new URL("../server/src/test-support/egress-guard.global-setup.ts", import.meta.url).pathname,
      "./test/local-server.test-fixture.ts",
    ],
    env: {
      [localServerVariable]: new URL(
        `./test-results/local-server-${process.pid}.json`,
        import.meta.url
      ).pathname,
    },
    setupFiles: [
      new URL("../server/src/test-support/egress-guard.setup.ts", import.meta.url).pathname,
    ],
  },
});
