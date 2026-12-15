import { PURE_SRC } from "./source-scope.mjs";

export default {
  plugins: [
    "../../tools/mutation/node_modules/@stryker-mutator/vitest-runner/dist/src/index.js",
    "../../tools/mutation/equivalents.mjs",
  ],
  ignorers: ["exact-equivalents"],
  testRunner: "vitest",
  vitest: { configFile: "vitest.mutation.config.ts" },
  concurrency: 4,
  mutate: [...PURE_SRC],
  coverageAnalysis: "perTest",
  mutator: {
    excludedMutations: ["StringLiteral", "ObjectLiteral"],
  },
  thresholds: { high: 100, low: 100, break: 100 },
  reporters: ["clear-text", "html", "json", "progress"],
  htmlReporter: { fileName: "reports/mutation/mutation.html" },
  tempDirName: ".stryker-tmp",
  ignorePatterns: [
    "**",
    "!/src/**/*.pure.ts",
    "!/src/**/*.pure.test.ts",
    "!/src/categories/internal/taxonomy-release.json",
    "!/package.json",
    "!/tsconfig.json",
    "!/tsconfig.portable.json",
    "!/bunfig.toml",
    "!/vitest.pure.config.ts",
    "!/vitest.mutation.config.ts",
    "!/source-scope.mjs",
    "!/coverage-scope.generated.mjs",
  ],
};
