import { relative, resolve } from "node:path";

type GraphModule = Readonly<{
  source: string;
  dependencies: ReadonlyArray<Readonly<{ resolved: string }>>;
}>;

type Graph = Readonly<{ modules: ReadonlyArray<GraphModule> }>;

type PublicationViolation = Readonly<{
  name: string;
  from: string;
  to: string;
  reason: string;
}>;

const serverModule = /^src\//u;

const testSource = /(?:\.(?:test|spec|fixture)|\.test-fixture)\.[cm]?[jt]sx?$/u;

const testRunner = new Set([
  "tools/cloudflare/vitest.config.ts",
  "tools/cloudflare/test-sequencer.ts",
  "tools/cloudflare/test-shards.ts",
  "tools/cloudflare/test-shards.test.ts",
]);

const sharedTestSupport = new Set([
  "../../scripts/dev-app-api.ts",
  "../../scripts/dev-browser-api.ts",
  "tools/cloudflare/workflow-test-runtime.ts",
]);

const isTestSupport = (path: string): boolean =>
  testSource.test(path) ||
  sharedTestSupport.has(path) ||
  testRunner.has(path) ||
  path.startsWith("src/test-support/");

export const serverPath = (source: string, packageRoot: string): string =>
  relative(packageRoot, resolve(packageRoot, source)).replaceAll("\\", "/");

const sliceDirectory = /^src\/(?!workers\/|kernel\/|test-support\/)([^/]+)\//u;

const slice = (path: string): string => {
  const match = sliceDirectory.exec(path);

  if (match === null) return "";

  const captured = match[1];

  if (captured === undefined) return "";

  return captured;
};

const isPureFile = (path: string): boolean => path.endsWith(".pure.ts");

const isStaticJsonData = (to: string): boolean => to.startsWith("src/") && to.endsWith(".json");

const isDeclarationsFile = (path: string): boolean =>
  /^src\/(?:[^/]+\/)+declarations\.ts$/u.test(path);

const isEffectModule = (to: string): boolean =>
  to === "effect" || to.startsWith("effect/") || /(?:^|\/)node_modules\/effect\//u.test(to);

const isBrowserSafeDeclarationTarget = (to: string): boolean =>
  isPureFile(to) ||
  isDeclarationsFile(to) ||
  to === "src/api.ts" ||
  isStaticJsonData(to) ||
  isEffectModule(to);

const testCodeReason =
  "Test code and fixtures never become production authority, even through an approved application composition.";

const pureReason =
  "A *.pure.ts file imports only *.pure.ts files, static JSON data under src/ and the pure parts of effect.";

const declarationsReason =
  "declarations.ts imports only declarations, *.pure.ts files, static JSON data, the API assembly and effect.";

const privacyReason =
  "A slice's internal directories are importable only from that slice; every other production file in the slice is part of its interface.";

const ruleViolations = (from: string, to: string): ReadonlyArray<PublicationViolation> => {
  const sourceSlice = slice(from);
  const targetSlice = slice(to);
  const sameSlice = sourceSlice === targetSlice;

  return [
    {
      name: "production-imports-test-code",
      reason: testCodeReason,
      violated: () => isTestSupport(to) && !isTestSupport(from),
    },
    {
      name: "pure-imports-only-pure",
      reason: pureReason,
      violated: () =>
        isPureFile(from) && !isPureFile(to) && !isEffectModule(to) && !isStaticJsonData(to),
    },
    {
      name: "declarations-import-outside-browser-safe",
      reason: declarationsReason,
      violated: () => isDeclarationsFile(from) && !isBrowserSafeDeclarationTarget(to),
    },
    {
      name: "slice-internal-is-private",
      reason: privacyReason,
      violated: () => targetSlice !== "" && /\/internal\//u.test(to) && !sameSlice,
    },
  ].flatMap((rule) =>
    rule.violated() ? [{ name: rule.name, reason: rule.reason, from, to }] : []
  );
};

const isBoundaryTarget = (from: string, to: string): boolean =>
  serverModule.test(to) ||
  to === "cloudflare:workers" ||
  isPureFile(from) ||
  isDeclarationsFile(from) ||
  (slice(from) !== "" && /\.[cm]?[jt]sx?$/u.test(to) && !to.includes("node_modules/"));

const boundaryTargets = (
  from: string,
  module: GraphModule,
  packageRoot: string
): ReadonlyArray<string> =>
  module.dependencies
    .map((dependency) => serverPath(dependency.resolved, packageRoot))
    .filter((to) => isBoundaryTarget(from, to));

export const boundaryViolations = (
  report: Graph,
  packageRoot: string
): ReadonlyArray<PublicationViolation> => {
  const modules = new Map(
    report.modules.map((module) => [serverPath(module.source, packageRoot), module])
  );

  return [...modules]
    .filter(([path]) => !path.includes("node_modules/"))
    .flatMap(([from, module]) =>
      boundaryTargets(from, module, packageRoot).flatMap((to) => ruleViolations(from, to))
    );
};
