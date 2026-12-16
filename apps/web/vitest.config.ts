import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { serverClientBoundary } from "./server-client-boundary.ts";

const nodeSessionTests = [
  "test/session/initial-session.test.ts",
  "test/session/login-destination.test.ts",
  "test/session/session-observer.test.ts",
];

export default defineConfig({
  plugins: [serverClientBoundary(), react()],
  resolve: {
    alias: {
      "@": Bun.fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    clearMocks: true,
    setupFiles: [
      Bun.fileURLToPath(
        new URL("../server/src/test-support/egress-guard.setup.ts", import.meta.url)
      ),
    ],
    maxWorkers: 4,
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          environment: "node",
          include: [
            "src/**/*.test.ts",
            "cloudflare/**/*.test.ts",
            "scripts/**/*.test.ts",
            "test/**/*.node.test.ts",
            ...nodeSessionTests,
          ],
        },
      },
      {
        extends: true,
        test: {
          name: "dom",
          environment: "jsdom",
          include: ["test/**/*.test.ts"],
          exclude: ["test/**/*.node.test.ts", ...nodeSessionTests],
        },
      },
    ],
    coverage: {
      provider: "istanbul",
      reportsDirectory: "coverage",
      reporter: ["text", "json-summary", "html"],
      include: ["src/browser/**/*.ts", "src/features/**/*.ts", "src/transport/**/*.ts"],
      exclude: ["src/features/browser-login/**", "src/features/provider-authentication/**"],
      thresholds: {
        "src/transport/**/*.ts": {
          branches: 90,
          functions: 90,
          lines: 90,
          statements: 90,
        },
      },
    },
  },
});
