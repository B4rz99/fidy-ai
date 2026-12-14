import { relative, resolve } from "node:path";

const serverModule = /^(?:src\/(?:core|shell)|cloudflare)\//u;

const testSource = /(?:\.(?:test|spec|fixture)|\.test-fixture)\.[cm]?[jt]sx?$/u;

const testRunner = new Set([
  "cloudflare/vitest.config.ts",
  "cloudflare/test-sequencer.ts",
  "cloudflare/test-shards.ts",
  "cloudflare/test-shards.test.ts",
]);

const sharedTestSupport = new Set([
  "../../scripts/dev-browser-api.ts",
  "cloudflare/signed-whatsapp.test-fixture.ts",
  "cloudflare/openai.test-fixture.ts",
  "src/shell/testing/credential-evidence-harness.ts",
  "src/shell/testing/crypto-harness.ts",
  "test/support/outbound-http.ts",
  "cloudflare/user-store.test-fixture.ts",
  "cloudflare/financial-user-store.test-fixture.ts",
  "cloudflare/erasure-purge.test-fixture.ts",
  "cloudflare/browser-bootstrap.test-fixture.ts",
  "cloudflare/workflow-test-runtime.ts",
]);

/** @param {string} path - Every registered harness and fixture is test-only, independently of its composition role. */
const isTestSupport = (path) =>
  testSource.test(path) || sharedTestSupport.has(path) || testRunner.has(path);

/** @param {string} source - Resolved graph module. @param {string} packageRoot - Graph cwd. */
export const serverPath = (source, packageRoot) =>
  relative(packageRoot, resolve(packageRoot, source)).replaceAll("\\", "/");

/** @param {string} path - Server-relative module path. */
const slice = (path) => {
  const match =
    /^(?:src\/(?:core|shell)\/(?:channels\/)?|cloudflare\/|test\/(?:core|shell)\/(?:channels\/)?)([^/]+)\//u.exec(
      path
    );

  return match?.[1];
};

/** @typedef {{name: string, from: string, to: string, reason: string}} PublicationViolation */

/** @typedef {{ source: string, dependencies: readonly { resolved: string }[] }} GraphModule */
/** @typedef {{ modules: readonly GraphModule[] }} Graph */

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
    .flatMap(([from, module]) => {
      const targets = module.dependencies
        .map((dependency) => serverPath(dependency.resolved, packageRoot))
        .filter(
          (to) =>
            serverModule.test(to) ||
            to === "cloudflare:workers" ||
            (slice(from) !== undefined &&
              /\.[cm]?[jt]sx?$/u.test(to) &&
              !to.includes("node_modules/"))
        );

      const sourceSlice = slice(from);

      return targets.flatMap((to) => {
        const targetSlice = slice(to);
        const sameSlice = sourceSlice === targetSlice;

        return [
          {
            name: "production-imports-test-code",
            reason:
              "Test code and fixtures never become production authority, even through an approved application composition.",
            violated: () => isTestSupport(to) && !isTestSupport(from),
          },
          {
            name: "portable-imports-platform",
            reason:
              "Portable core and shell never import a Cloudflare implementation; native adapters depend on portable declarations and behavior.",
            violated: () => /^src\/(?:core|shell)\//u.test(from) && /^cloudflare[/:]/u.test(to),
          },
          {
            name: "core-imports-platform",
            reason:
              "The functional core knows no shell, platform or runtime composition, including through type-only edges.",
            violated: () => from.startsWith("src/core/") && !to.startsWith("src/core/"),
          },
          {
            name: "slice-internal-is-private",
            reason:
              "A slice's internal directories are importable only from that slice; every other production file in the slice is part of its interface.",
            violated: () => targetSlice !== undefined && /\/internal\//u.test(to) && !sameSlice,
          },
        ].flatMap((rule) =>
          rule.violated() ? [{ name: rule.name, reason: rule.reason, from, to }] : []
        );
      });
    });
};
