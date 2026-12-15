#!/usr/bin/env bun

import { decodeBuildMetafile } from "./build-metafile";

const serverRoot = Bun.fileURLToPath(new URL("..", import.meta.url))
  .replaceAll("\\", "/")
  .replace(/\/$/u, "");

const workspaceRoot = Bun.fileURLToPath(new URL("../../../", import.meta.url))
  .replaceAll("\\", "/")
  .replace(/\/$/u, "");

const entrypoints = [
  "src/client.ts",
  "src/browser-bootstrap.ts",
  "src/browser-transport.ts",
  "src/native-http/runtime.ts",
];

const safeSource = [
  /^src\/client\.ts$/u,
  /^src\/shell\/native-http\/runtime\.ts$/u,
  /^src\/native-http\/runtime\.ts$/u,
  /^src\/(?:browser-bootstrap|browser-transport)\.ts$/u,
  /^src\/api\.ts$/u,
  /^src\/observability\/trace\/declarations\.ts$/u,
  /^src\/shell\/(?:browser-transport|processing-consent|identity|categories|transactions|subscription|tokens|budgets|dashboard|insights|recurring|recurring-plans|connections|public-http|schema-codecs|browser-login|recovery|ingestion|web-session|web-authentication|provider-authentication|oauth-agents|memory|quotas|onboarding)\/contract\.ts$/u,
  /^src\/shell\/agent\/contract\.ts$/u,
  /^src\/shell\/observability\/trace\/contract\.ts$/u,
  /^src\/core\//u,
  /^src\/[^/]+\/.*\.pure\.ts$/u,
  /^src\/[^/]+\/declarations\.ts$/u,
  /^src\/shell\/api\.ts$/u,
  /^src\/shell\/(?:canonical-catalog|canonical-policy|authorization|operations)\/contract\.ts$/u,
  /^src\/shell\/email-authentication\/contract\.ts$/u,
  /^src\/shell\/partial-input\/contract\.ts$/u,
  /^src\/shell\/authorization\/runtime\.ts$/u,
  /^src\/authorization\/runtime\.ts$/u,
  /^src\/shell\/canonical-operations\/contract\.ts$/u,
  /^src\/shell\/canonical-policy\/operations\.ts$/u,
  /^src\/canonical-policy\/operations\.ts$/u,
  /^src\/shell\/browser-transport\/operations\.ts$/u,
  /^src\/browser-transport\/operations\.ts$/u,
] as const;

const safeDependency = [
  /^node_modules\/effect\//u,
  /^node_modules\/fast-check\//u,
  /^node_modules\/pure-rand\//u,
] as const;

const forbiddenDependency = [
  /^node_modules\/effect\/dist\/sql(?:\/|$)/u,
  /^node_modules\/@effect\/ai(?:-|\/)/u,
  /^node_modules\/@effect\/platform(?:-|\/)/u,
  /^node_modules\/@effect\/sql(?:-|\/)/u,
  /^node_modules\/@kapso\//u,
  /^(?:node:|bun:)?(?:assert|child_process|cluster|crypto|dgram|dns|fs|http|https|module|net|os|path|perf_hooks|process|stream|timers|tls|tty|util|v8|vm|worker_threads)(?:\/|$)/u,
] as const;

const repositoryPath = (path: string): string => {
  const normalized = path.replaceAll("\\", "/");

  const absolute = Bun.fileURLToPath(new URL(normalized, `file://${serverRoot}/`)).replaceAll(
    "\\",
    "/"
  );

  const root = absolute.startsWith(`${serverRoot}/`) ? serverRoot : workspaceRoot;

  return absolute.startsWith(`${root}/`) ? absolute.slice(root.length + 1) : normalized;
};

const outdir = `/tmp/fidy-browser-client-${process.pid}`;

const removeOutput = (): void => {
  const result = Bun.spawnSync(["rm", "-rf", outdir], { stderr: "pipe" });

  if (result.exitCode !== 0) {
    throw new Error(new TextDecoder().decode(result.stderr));
  }
};

removeOutput();

const mkdir = Bun.spawnSync(["mkdir", "-p", outdir], { stderr: "pipe" });

if (mkdir.exitCode !== 0) {
  throw new Error(new TextDecoder().decode(mkdir.stderr));
}

try {
  const result = await Bun.build({
    entrypoints: entrypoints.map((entrypoint) => `${serverRoot}/${entrypoint}`),
    metafile: true,
    outdir,
    target: "browser",
  });

  if (!result.success) {
    const logs = result.logs.map((log) => JSON.stringify(log)).join("\n");
    throw new Error(`Browser client build failed.\n${logs}`);
  }

  const metafile = decodeBuildMetafile(result.metafile);
  const inputs = Object.keys(metafile.inputs).map(repositoryPath);

  const unexpectedInput = inputs.filter(
    (input) =>
      !safeSource.some((pattern) => pattern.test(input)) &&
      !safeDependency.some((pattern) => pattern.test(input))
  );

  const forbidden = inputs.filter((input) =>
    forbiddenDependency.some((pattern) => pattern.test(input))
  );

  if (unexpectedInput.length > 0 || forbidden.length > 0) {
    const sections = [
      unexpectedInput.length > 0
        ? `Unexpected modules in ${entrypoints.join(", ")}:\n${unexpectedInput.map((path) => `  - ${path}`).join("\n")}`
        : undefined,
      forbidden.length > 0
        ? `Forbidden dependencies in ${entrypoints.join(", ")}:\n${forbidden.map((path) => `  - ${path}`).join("\n")}`
        : undefined,
    ].filter((section): section is string => section !== undefined);

    throw new Error(
      `${sections.join("\n")}\nThe browser client seam may derive from admitted declarations, not server implementations.`
    );
  }

  process.stdout.write(`browser client graph clean: ${inputs.length} bundled modules\n`);
} finally {
  removeOutput();
}
