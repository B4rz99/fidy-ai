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

await test("privacy allows slices to reach their own internals and rejects foreign internals", () => {
  const files = {
    "src/source/operations.ts":
      'import { value } from "~/target/operations"; export const result = value;',
    "src/target/operations.ts": 'export { value } from "~/target/internal/value";',
    "src/target/internal/value.ts": "export const value = 1;",
  };

  const allowed = inspect("server", files);
  assert.equal(allowed.status, 0, allowed.output);

  const rejected = inspect("server", {
    ...files,
    "src/source/operations.ts":
      'import { value } from "~/target/internal/value"; export const result = value;',
  });

  assert.equal(rejected.status, 1);
  assert.match(
    rejected.output,
    /slice-internal-is-private: src\/source\/operations\.ts → src\/target\/internal\/value\.ts/
  );
});

await test("purity allows pure-to-pure imports including type-only edges and rejects impure pure files", () => {
  const allowed = inspect("server", {
    "src/example/decisions.pure.ts": "export type Decision = string;",
    "src/example/model.pure.ts":
      'import type { Decision } from "./decisions.pure"; export type Model = Decision;',
  });

  assert.equal(allowed.status, 0, allowed.output);

  const rejectedImpure = inspect("server", {
    "src/example/example.ts": "export const value = 1;",
    "src/example/model.pure.ts":
      'import { value } from "~/example/example"; export const pure = value;',
  });

  assert.equal(rejectedImpure.status, 1);
  assert.match(rejectedImpure.output, /pure-imports-only-pure: src\/example\/model\.pure\.ts/);

  const rejectedPlatform = inspect("server", {
    "src/example/x.pure.ts":
      'import { readFileSync } from "node:fs"; export const read = readFileSync;',
  });

  assert.equal(rejectedPlatform.status, 1);
  assert.match(rejectedPlatform.output, /pure-imports-no-platform: src\/example\/x\.pure\.ts/);
});

await test("browser safety allows browser-safe declarations and restricts API assembly and browser publications", () => {
  const declarationsAllowed = inspect("server", {
    "src/example/model.pure.ts": "export type Value = string;",
    "src/example/declarations.ts":
      'import { type Value } from "./model.pure"; export type Declaration = Value;',
  });

  assert.equal(declarationsAllowed.status, 0, declarationsAllowed.output);

  const declarationsRejected = inspect("server", {
    "src/example/example.ts": "export const value = 1;",
    "src/example/declarations.ts":
      'import { value } from "~/example/example"; export type Declaration = typeof value;',
  });

  assert.equal(declarationsRejected.status, 1);
  assert.match(
    declarationsRejected.output,
    /declarations-import-outside-browser-safe: src\/example\/declarations\.ts/
  );

  const apiAllowed = inspect("server", {
    "src/example/declarations.ts": "export const operation = 1;",
    "src/api.ts": 'export { operation } from "~/example/declarations";',
  });

  assert.equal(apiAllowed.status, 0, apiAllowed.output);

  const apiRejected = inspect("server", {
    "src/example/helper.ts": "export const helper = 1;",
    "src/api.ts": 'export { helper } from "~/example/helper";',
  });

  assert.equal(apiRejected.status, 1);
  assert.match(apiRejected.output, /api-assembly-imports-beyond-operations: src\/api\.ts/);

  const publicationAllowed = inspect("server", {
    "src/example/model.pure.ts": "export type Value = string;",
    "src/example/declarations.ts": "export type Declaration = string;",
    "src/client.ts":
      'export type { Value } from "~/example/model.pure"; export type { Declaration } from "~/example/declarations";',
  });

  assert.equal(publicationAllowed.status, 0, publicationAllowed.output);

  const publicationRejected = inspect("server", {
    "src/example/example.ts": "export const value = 1;",
    "src/client.ts": 'export { value } from "~/example/example";',
  });

  assert.equal(publicationRejected.status, 1);
  assert.match(publicationRejected.output, /browser-publication-target: src\/client\.ts/);
});

await test("roots reject production imports of worker entrypoints and slices importing the client publication", () => {
  const workerAllowed = inspect("server", {
    "src/workers/core-worker.ts": "export const worker = 1;",
    "src/example/worker.test.ts":
      'import { worker } from "~/workers/core-worker"; export const check = worker;',
  });

  assert.equal(workerAllowed.status, 0, workerAllowed.output);

  const workerRejected = inspect("server", {
    "src/workers/core-worker.ts": "export const worker = 1;",
    "src/example/helper.ts":
      'import { worker } from "~/workers/core-worker"; export const helper = worker;',
  });

  assert.equal(workerRejected.status, 1);
  assert.match(
    workerRejected.output,
    /native-composition-root-backedge: src\/example\/helper\.ts → src\/workers\/core-worker\.ts/
  );

  const clientRejected = inspect("server", {
    "src/client.ts": "export const client = 1;",
    "src/example/helper.ts": 'import { client } from "~/client"; export const helper = client;',
  });

  assert.equal(clientRejected.status, 1);
  assert.match(
    clientRejected.output,
    /server-imports-browser-publication: src\/example\/helper\.ts → src\/client\.ts/
  );
});

await test("worker roots protect every file in the workers directory", () => {
  const worker = "src/workers/new-worker.ts";

  const allowed = inspect("server", {
    [worker]: "export const worker = 1;",
    "src/example/worker-boot.test.ts":
      'import { worker } from "~/workers/new-worker"; export const check = worker;',
    "src/example/worker-boot.test-fixture.ts":
      'import { worker } from "~/workers/new-worker"; export const fixture = worker;',
  });

  assert.equal(allowed.status, 0, allowed.output);

  const rejected = inspect("server", {
    [worker]: "export const worker = 1;",
    "src/example/helper.ts":
      'import { worker } from "~/workers/new-worker"; export const helper = worker;',
  });

  assert.equal(rejected.status, 1);
  assert.match(
    rejected.output,
    /native-composition-root-backedge: src\/example\/helper\.ts → src\/workers\/new-worker\.ts/
  );
});

await test("hygiene rejects test code imports and dependency cycles and allows acyclic production imports", () => {
  const allowed = inspect("server", {
    "src/example/helper.ts": "export const helper = 1;",
    "src/example/operations.ts": 'import { helper } from "./helper"; export const value = helper;',
    "src/example/operations.test.ts":
      'import { value } from "./operations"; export const check = value;',
  });

  assert.equal(allowed.status, 0, allowed.output);

  const testImport = inspect("server", {
    "src/example/feature.test.ts": "export const fixture = 1;",
    "src/example/production.ts":
      'import { fixture } from "./feature.test"; export const value = fixture;',
  });

  assert.equal(testImport.status, 1);
  assert.match(testImport.output, /production-imports-test-code: src\/example\/production\.ts/);

  const cycle = inspect("server", {
    "src/example/left.ts": 'export { value } from "./right";',
    "src/example/right.ts": 'export { value } from "./left";',
  });

  assert.equal(cycle.status, 1);
  assert.match(cycle.output, /cycle: src\/example\/left\.ts/);
});

await test("empty, incomplete and unresolved graphs cannot pass", () => {
  /** @type {Array<[Record<string, string>, string | undefined, RegExp]>} */
  const cases = [
    [{ "src/.keep": "" }, undefined, /cruised 0 modules/],
    [
      {
        "src/example/operations.ts": "export const value = 1;",
        "src/target/declarations.ts": "export type Value = string;",
      },
      "operations",
      /omitted source inputs/,
    ],
    [
      {
        "src/example/operations.ts":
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
    "src/whatsapp/internal/kapso-client.ts":
      'import { client } from "effect/http/HttpClient"; export const transport = client;',
    "src/memory/internal/summary.ts":
      'import { model } from "effect/ai/LanguageModel"; export const inference = model;',
  });

  assert.equal(result.status, 1);
  assert.match(
    result.output,
    /provider-callers-import-raw-http: src\/whatsapp\/internal\/kapso-client\.ts/
  );
  assert.match(
    result.output,
    /hosted-inference-orchestration-imports-provider: src\/memory\/internal\/summary\.ts/
  );
});
