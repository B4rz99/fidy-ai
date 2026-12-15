import { relative, resolve } from "node:path";
import { SHELL_ORIGIN_SRC } from "../../apps/server/source-scope.mjs";

const serverModule = /^(?:src\/|cloudflare\/)/u;

const shellOriginFiles = new Set(SHELL_ORIGIN_SRC);

const isPortableSource = (path = "") =>
  /^src\/(?:core|shell)\//u.test(path) || shellOriginFiles.has(path);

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
  "src/web-session/app-login.test-fixture.ts",
  "src/test-support/signed-whatsapp.test-fixture.ts",
  "src/ai/openai.test-fixture.ts",
  "src/test-support/credential-evidence-harness.ts",
  "src/test-support/crypto-harness.ts",
  "src/test-support/outbound-http.ts",
  "src/test-support/user-store.test-fixture.ts",
  "src/test-support/financial-user-store.test-fixture.ts",
  "src/test-support/erasure-purge.test-fixture.ts",
  "src/test-support/browser-bootstrap.test-fixture.ts",
  "tools/cloudflare/workflow-test-runtime.ts",
]);

/** @param {string} path - Every registered harness and fixture is test-only, independently of its composition role. */
const isTestSupport = (path) =>
  testSource.test(path) ||
  sharedTestSupport.has(path) ||
  testRunner.has(path) ||
  path.startsWith("src/test-support/");

/** @param {string} source - Resolved graph module. @param {string} packageRoot - Graph cwd. */
export const serverPath = (source, packageRoot) =>
  relative(packageRoot, resolve(packageRoot, source)).replaceAll("\\", "/");

const oldSlice =
  /^(?:src\/(?:core|shell)\/(?:channels\/)?|cloudflare\/|test\/(?:core|shell)\/(?:channels\/)?)([^/]+)\//u;

const sliceDirectory = /^src\/(?!core\/|shell\/|workers\/|kernel\/|test-support\/)([^/]+)\//u;

/** @param {string} path - Server-relative module path. */
const slice = (path) => {
  const legacy = oldSlice.exec(path)?.[1];

  if (legacy !== undefined) return legacy;

  return sliceDirectory.exec(path)?.[1];
};

const isPureFile = (path = "") => path.endsWith(".pure.ts");

const isStaticJsonData = (to = "") => to.startsWith("src/") && to.endsWith(".json");

const isDeclarationsFile = (path = "") =>
  /^src\/(?!core\/|shell\/)[^/]+(?:\/[^/]+)*\/declarations\.ts$/u.test(path);

const isShellContract = (path = "") => /^src\/shell\/.+\/contract\.ts$/u.test(path);

const isEffectModule = (to = "") =>
  to === "effect" || to.startsWith("effect/") || /(?:^|\/)node_modules\/effect\//u.test(to);

const isBrowserSafeDeclarationTarget = (to = "") =>
  isPureFile(to) ||
  to.startsWith("src/core/") ||
  /^src\/(?!core\/|shell\/)[^/]+(?:\/[^/]+)*\/declarations\.ts$/u.test(to) ||
  isShellContract(to) ||
  to === "src/api.ts" ||
  isStaticJsonData(to) ||
  isEffectModule(to);

/** @typedef {{name: string, from: string, to: string, reason: string}} PublicationViolation */

/** @typedef {{ source: string, dependencies: readonly { resolved: string }[] }} GraphModule */
/** @typedef {{ modules: readonly GraphModule[] }} Graph */

const testCodeReason =
  "Test code and fixtures never become production authority, even through an approved application composition.";

const portablePlatformReason =
  "Portable core and shell never import a Cloudflare implementation; native adapters depend on portable declarations and behavior.";

const corePlatformReason =
  "The functional core knows no shell, platform or runtime composition, including through type-only edges.";

const pureReason =
  "A *.pure.ts file imports only *.pure.ts files, the pure core tree, static JSON data and the pure parts of effect.";

const declarationsReason =
  "declarations.ts imports only declarations, shell contracts, *.pure.ts, the pure core tree, the API assembly and effect.";

const privacyReason =
  "A slice's internal directories are importable only from that slice; every other production file in the slice is part of its interface.";

const ruleViolations = (from = "", to = "") => {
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
      name: "portable-imports-platform",
      reason: portablePlatformReason,
      violated: () => isPortableSource(from) && /^cloudflare[/:]/u.test(to),
    },
    {
      name: "core-imports-platform",
      reason: corePlatformReason,
      violated: () =>
        from.startsWith("src/core/") && !to.startsWith("src/core/") && !isPureFile(to),
    },
    {
      name: "pure-imports-only-pure",
      reason: pureReason,
      violated: () =>
        isPureFile(from) &&
        !isPureFile(to) &&
        !to.startsWith("src/core/") &&
        !isEffectModule(to) &&
        !isStaticJsonData(to),
    },
    {
      name: "declarations-import-outside-browser-safe",
      reason: declarationsReason,
      violated: () => isDeclarationsFile(from) && !isBrowserSafeDeclarationTarget(to),
    },
    {
      name: "slice-internal-is-private",
      reason: privacyReason,
      violated: () => targetSlice !== undefined && /\/internal\//u.test(to) && !sameSlice,
    },
  ].flatMap((rule) =>
    rule.violated() ? [{ name: rule.name, reason: rule.reason, from, to }] : []
  );
};

const isPortableNamedFile = (path = "") => isPureFile(path) || isDeclarationsFile(path);

const isBoundaryTarget = (from = "", to = "") =>
  serverModule.test(to) ||
  to === "cloudflare:workers" ||
  isPortableNamedFile(from) ||
  (slice(from) !== undefined && /\.[cm]?[jt]sx?$/u.test(to) && !to.includes("node_modules/"));

const boundaryTargets = (
  from = "",
  module = { dependencies: Object.freeze([{ resolved: "" }]) },
  packageRoot = ""
) =>
  module.dependencies
    .map((dependency) => serverPath(dependency.resolved, packageRoot))
    .filter((to) => isBoundaryTarget(from, to));

/**
 * @param {Graph} report - Complete resolved graph.
 * @param {string} packageRoot - Graph cwd.
 * @returns {PublicationViolation[]} All publication violations, including type-only edges.
 */
export const boundaryViolations = (report, packageRoot) => {
  const modules = new Map(
    report.modules.map((module) => [serverPath(module.source, packageRoot), module])
  );

  return [...modules]
    .filter(([path]) => !path.includes("node_modules/"))
    .flatMap(([from, module]) =>
      boundaryTargets(from, module, packageRoot).flatMap((to) => ruleViolations(from, to))
    );
};
