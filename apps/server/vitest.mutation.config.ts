import { defineConfig } from "vitest/config";
import pure from "./vitest.pure.config";

export default defineConfig({
  ...pure,
  test: { ...pure.test, setupFiles: [], isolate: true },
});
