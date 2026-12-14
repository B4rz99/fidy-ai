import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import serverConfig from "../../apps/server/.dependency-cruiser.mjs";
import webConfig from "../../apps/web/.dependency-cruiser.mjs";

const toolsRoot = dirname(fileURLToPath(import.meta.url));

/** @param {string} application - Fixture application. @param {Record<string, string>} files - Fixture sources. @param {{entrypoint?: string, exclude?: string, publication?: boolean}} [options] - CLI and coverage fault. */
const inspect = (application, files, { entrypoint = "run.mjs", exclude } = {}) => {
  const temporary = mkdtempSync(join(tmpdir(), "fidy-architecture-"));
  const root = join(temporary, "apps", application);
  const config = application === "server" ? serverConfig : webConfig;
  const options = { ...config.options, tsConfig: { fileName: "tsconfig.json" } };

  if (exclude !== undefined) options.exclude = { path: exclude };

  const fixtureFiles = {
    "schema.d.ts": "declare const placeholder: string;",
    ...files,
    ".dependency-cruiser.mjs": `export default ${JSON.stringify({ ...config, options })};`,
    "tsconfig.json": JSON.stringify({
      compilerOptions: { paths: { "~/*": ["./src/*"], "@/*": ["./src/*"] } },
    }),
  };

  try {
    for (const [path, source] of Object.entries(fixtureFiles)) {
      const target = join(root, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, source);
    }

    const commandArguments = [join(toolsRoot, entrypoint), root, "src"];
    const result = spawnSync("bun", commandArguments, { encoding: "utf8" });

    assert.equal(result.error, undefined);

    return { status: result.status, output: result.stdout + result.stderr };
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
};

await test("resolved aliases and type-only imports obey Core to Shell direction", () => {
  const result = inspect("server", {
    "src/core/example/contract.ts":
      'import type { Value } from "~/shell/example/contract"; export type Result = Value;',
    "src/shell/example/contract.ts": "export type Value = string;",
  });

  assert.equal(result.status, 1);
  assert.match(result.output, /core-imports-platform: src\/core\/example\/contract.ts/);
});

await test("interface imports pass while foreign internal imports fail", () => {
  const files = {
    "src/core/source/operations.ts":
      'import { value } from "~/core/target/operations"; export const result = value;',
    "src/core/target/operations.ts": 'export { value } from "~/core/target/internal/value";',
    "src/core/target/internal/value.ts": "export const value = 1;",
  };

  const allowed = inspect("server", files);
  assert.equal(allowed.status, 0, allowed.output);

  const rejected = inspect("server", {
    ...files,
    "src/core/source/operations.ts":
      'import { value } from "~/core/target/internal/value"; export const result = value;',
  });

  assert.equal(rejected.status, 1);
  assert.match(rejected.output, /slice-internal-is-private: src\/core\/source\/operations.ts/);
});

await test("a slice's shell code reaches its own shell and core internals across trees", () => {
  const files = {
    "src/shell/ingestion/runtime.ts":
      'import { capture } from "~/shell/ingestion/internal/capture"; import { rule } from "~/core/ingestion/internal/rule"; export const value = { capture, rule };',
    "src/shell/ingestion/internal/capture.ts": "export const capture = 1;",
    "src/core/ingestion/internal/rule.ts": "export const rule = 1;",
  };

  const allowed = inspect("server", files);
  assert.equal(allowed.status, 0, allowed.output);

  const rejected = inspect("server", {
    ...files,
    "src/shell/ingestion/runtime.ts":
      'import { rule } from "~/core/other/internal/rule"; export const value = rule;',
    "src/core/other/internal/rule.ts": "export const rule = 1;",
  });

  assert.equal(rejected.status, 1);
  assert.match(rejected.output, /slice-internal-is-private: src\/shell\/ingestion\/runtime.ts/);
});

await test("empty, incomplete and unresolved graphs cannot pass", () => {
  /** @type {Array<[Record<string, string>, string | undefined, RegExp]>} */
  const cases = [
    [{ "src/.keep": "" }, undefined, /cruised 0 modules/],
    [
      {
        "src/core/example/operations.ts": "export const value = 1;",
        "src/core/target/contract.ts": "export type Value = string;",
      },
      "operations",
      /omitted source inputs/,
    ],
    [
      {
        "src/core/example/operations.ts":
          'import { missing } from "./missing"; export const value = missing;',
      },
      undefined,
      /unresolved-dependency/,
    ],
  ];

  for (const [files, exclude, diagnostic] of cases) {
    const result = inspect("server", files, { exclude });
    assert.equal(result.status, 1);
    assert.match(result.output, diagnostic);
  }
});

await test("the web command enforces feature privacy and permits feature publication", () => {
  const files = {
    "src/app/routes.tsx":
      'import { value } from "@/features/example/feature"; export const route = value;',
    "src/features/example/feature.tsx": "export const value = 1;",
    "src/features/example/internal/value.ts": "export const value = 1;",
  };

  assert.equal(inspect("web", files).status, 0);

  const prepared = inspect("web", {
    ...files,
    "src/app/routes.tsx":
      'import { prepare } from "@/features/example/code"; export const route = prepare;',
    "src/features/example/code.ts":
      'export const prepare = () => import("@/features/example/internal/value");',
  });

  assert.equal(prepared.status, 0, prepared.output);

  const rejected = inspect("web", {
    ...files,
    "src/app/routes.tsx":
      'import { value } from "@/features/example/internal/value"; export const route = value;',
  });

  assert.equal(rejected.status, 1);
  assert.match(rejected.output, /application-imports-feature-private/);
});

await test("ordinary provider files cannot bypass transport or inference through package submodules", () => {
  const result = inspect("server", {
    "node_modules/effect/package.json": JSON.stringify({
      name: "effect",
      exports: { "./*": "./dist/*.js" },
    }),
    "node_modules/effect/dist/http/HttpClient.js": "export const client = 1;",
    "node_modules/effect/dist/ai/LanguageModel.js": "export const model = 1;",
    "src/shell/channels/whatsapp/internal/adapter.ts":
      'import { client } from "effect/http/HttpClient"; export const transport = client;',
    "src/shell/memory/internal/summary.ts":
      'import { model } from "effect/ai/LanguageModel"; export const inference = model;',
  });

  assert.equal(result.status, 1);
  assert.match(
    result.output,
    /provider-callers-import-raw-http: src\/shell\/channels\/whatsapp\/internal\/adapter.ts/
  );
  assert.match(
    result.output,
    /hosted-inference-orchestration-imports-provider: src\/shell\/memory\/internal\/summary.ts/
  );
});

await test("slice-major gates reject foreign internal imports, impure pure files, and unsafe declarations", () => {
  const privacy = inspect("server", {
    "src/example/internal/secret.ts": "export const secret = 1;",
    "src/other/helper.ts":
      'import { secret } from "~/example/internal/secret"; export const value = secret;',
  });

  assert.equal(privacy.status, 1);
  assert.match(privacy.output, /slice-internal-is-private: src\/other\/helper\.ts/);

  const purity = inspect("server", {
    "src/example/example.ts": "export const value = 1;",
    "src/example/model.pure.ts":
      'import { value } from "~/example/example"; export const pure = value;',
  });

  assert.equal(purity.status, 1);
  assert.match(purity.output, /pure-imports-only-pure: src\/example\/model\.pure\.ts/);

  const declarations = inspect("server", {
    "src/example/example.ts": "export const value = 1;",
    "src/example/declarations.ts":
      'import { value } from "~/example/example"; export type Declaration = typeof value;',
  });

  assert.equal(declarations.status, 1);
  assert.match(
    declarations.output,
    /declarations-import-outside-browser-safe: src\/example\/declarations\.ts/
  );

  const allowed = inspect("server", {
    "src/example/model.pure.ts": "export type Value = string;",
    "src/example/declarations.ts":
      'import { type Value } from "./model.pure"; export type Declaration = Value;',
  });

  assert.equal(allowed.status, 0, allowed.output);
});

await test("a slice-major pure file cannot import node builtins", () => {
  const result = inspect("server", {
    "src/example/x.pure.ts":
      'import { readFileSync } from "node:fs"; export const read = readFileSync;',
  });

  assert.equal(result.status, 1);
  assert.match(result.output, /core-imports-the-world: src\/example\/x\.pure\.ts/);
});
