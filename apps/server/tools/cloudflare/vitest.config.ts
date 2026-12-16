import { defineConfig } from "vitest/config";
import { bundlesVariable } from "../../src/test-support/worker-bundles.test-fixture";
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
    setupFiles: [new URL("../../src/test-support/egress-guard.setup.ts", import.meta.url).pathname],
    globalSetup: ["./src/test-support/worker-bundles.test-fixture.ts"],
    env: {
      [bundlesVariable]: new URL(
        `../../test-results/worker-bundles-${process.pid}`,
        import.meta.url
      ).pathname,
    },
    pool: "forks",
    fileParallelism: true,
    maxWorkers: 4,
    silent: "passed-only",
  },
});
