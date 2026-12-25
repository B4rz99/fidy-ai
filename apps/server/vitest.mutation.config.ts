import { defineConfig } from "vitest/config";
import pure from "./vitest.pure.config";

export default defineConfig({
  resolve: pure.resolve,
  test: { ...pure.test, setupFiles: [], isolate: true },
});
