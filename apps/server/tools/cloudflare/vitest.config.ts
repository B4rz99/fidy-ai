import { defineConfig } from "vitest/config";
import { CloudflareTestSequencer } from "./test-sequencer";

export default defineConfig({
  resolve: {
    alias: {
      "~": new URL("../../src", import.meta.url).pathname,
      "cloudflare:workers": new URL("./workflow-test-runtime.ts", import.meta.url).pathname,
    },
  },
  test: {
    include: ["src/**/*.adapter.test.ts", "tools/cloudflare/test-shards.test.ts"],
    sequence: { sequencer: CloudflareTestSequencer },
    globalSetup: [
      new URL("../../src/test-support/store-image-setup.test-fixture.ts", import.meta.url).pathname,
    ],
    setupFiles: ["egress-guard.setup.ts", "runtime-pool.setup.ts"].map(
      (file) => new URL(`../../src/test-support/${file}`, import.meta.url).pathname
    ),
    pool: "forks",
    fileParallelism: true,
    isolate: false,
    restoreMocks: true,
    unstubGlobals: true,
    maxWorkers: 4,
    testTimeout: 15_000,
    silent: "passed-only",
  },
});
