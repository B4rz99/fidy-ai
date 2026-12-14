import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "~": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    include: ["test/shell/ingestion/**/*.test.ts", "src/ingestion/**/*.test.ts"],
    exclude: ["src/**/*.pure.test.ts", "src/**/*.adapter.test.ts"],
    clearMocks: true,
    environment: "node",
    pool: "forks",
    coverage: { enabled: false },
  },
});
