import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import serverConfig from "../../apps/server/.dependency-cruiser.mjs";
import webConfig from "../../apps/web/.dependency-cruiser.mjs";
import { inspectGraph } from "./inspect.mts";

const toolsRoot = dirname(fileURLToPath(import.meta.url));

const inspectWithCommand = (entrypoint = "", root = "", roots = [""]) => {
  const result = spawnSync("bun", [join(toolsRoot, entrypoint), root, ...roots], {
    encoding: "utf8",
  });

  assert.equal(result.error, undefined);

  return { status: result.status, output: result.stdout + result.stderr };
};

/** @param {string} application - Fixture application. @param {Record<string, string>} files - Fixture sources. @param {{entrypoint?: string, exclude?: string, publication?: boolean}} [options] - CLI and coverage fault. */
const inspect = async (application, files, { entrypoint, exclude } = {}) => {
  const temporary = mkdtempSync(join(tmpdir(), "fidy-architecture-"));
  const root = join(temporary, "apps", application);
  const config = application === "server" ? serverConfig : webConfig;
  const options = { ...config.options, tsConfig: { fileName: "tsconfig.json" } };

  if (exclude !== undefined) options.exclude = { path: exclude };

  const mobile = application === "mobile";
  const paths = { "@/*": ["./src/*"], "~/*": ["./src/*", "../server/src/*"] };

  const fixtureFiles = {
    "cli/.keep": "",
    "test/.keep": "",
    "schema.d.ts": "declare const placeholder: string;",
    ...files,
    ".dependency-cruiser.mjs": mobile
      ? readFileSync(new URL("../../apps/mobile/.dependency-cruiser.mjs", import.meta.url), "utf8")
      : `export default ${JSON.stringify({ ...config, options })};`,
    "tsconfig.dependencies.json": JSON.stringify({ compilerOptions: { paths } }),
    "tsconfig.json": JSON.stringify({ compilerOptions: { paths } }),
  };

  try {
    for (const [path, source] of Object.entries(fixtureFiles)) {
      const target = join(root, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, source);
    }

    const roots = mobile ? ["src", "cli", "test"] : ["src"];

    if (entrypoint !== undefined) return inspectWithCommand(entrypoint, root, roots);

    return await inspectGraph({ directory: root, roots }).catch((error) => ({
      status: 1,
      output: String(error),
    }));
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
};

await test("privacy allows slices to reach their own internals and rejects foreign internals", async () => {
  const files = {
    "src/source/operations.ts":
      'import { value } from "~/target/operations"; export const result = value;',
    "src/target/operations.ts": 'export { value } from "~/target/internal/value";',
    "src/target/internal/value.ts": "export const value = 1;",
  };

  const allowed = await inspect("server", files);
  assert.equal(allowed.status, 0, allowed.output);

  const rejected = await inspect("server", {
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

await test("purity allows pure-to-pure imports including type-only edges and rejects impure pure files", async () => {
  const allowed = await inspect("server", {
    "src/example/decisions.pure.ts": "export type Decision = string;",
    "src/example/model.pure.ts":
      'import type { Decision } from "./decisions.pure"; export type Model = Decision;',
  });

  assert.equal(allowed.status, 0, allowed.output);

  const rejectedImpure = await inspect("server", {
    "src/example/example.ts": "export const value = 1;",
    "src/example/model.pure.ts":
      'import { value } from "~/example/example"; export const pure = value;',
  });

  assert.equal(rejectedImpure.status, 1);
  assert.match(rejectedImpure.output, /pure-imports-only-pure: src\/example\/model\.pure\.ts/);

  const rejectedPlatform = await inspect("server", {
    "src/example/x.pure.ts":
      'import { readFileSync } from "node:fs"; export const read = readFileSync;',
  });

  assert.equal(rejectedPlatform.status, 1);
  assert.match(rejectedPlatform.output, /pure-imports-no-platform: src\/example\/x\.pure\.ts/);
});

await test("browser safety allows browser-safe declarations and restricts API assembly and browser publications", async () => {
  const declarationsAllowed = await inspect("server", {
    "src/example/model.pure.ts": "export type Value = string;",
    "src/example/declarations.ts":
      'import { type Value } from "./model.pure"; export type Declaration = Value;',
  });

  assert.equal(declarationsAllowed.status, 0, declarationsAllowed.output);

  const declarationsRejected = await inspect("server", {
    "src/example/example.ts": "export const value = 1;",
    "src/example/declarations.ts":
      'import { value } from "~/example/example"; export type Declaration = typeof value;',
  });

  assert.equal(declarationsRejected.status, 1);
  assert.match(
    declarationsRejected.output,
    /declarations-import-outside-browser-safe: src\/example\/declarations\.ts/
  );

  const apiAllowed = await inspect("server", {
    "src/example/declarations.ts": "export const operation = 1;",
    "src/api.ts": 'export { operation } from "~/example/declarations";',
  });

  assert.equal(apiAllowed.status, 0, apiAllowed.output);

  const apiRejected = await inspect("server", {
    "src/example/helper.ts": "export const helper = 1;",
    "src/api.ts": 'export { helper } from "~/example/helper";',
  });

  assert.equal(apiRejected.status, 1);
  assert.match(apiRejected.output, /api-assembly-imports-beyond-operations: src\/api\.ts/);

  const publicationAllowed = await inspect("server", {
    "src/example/model.pure.ts": "export type Value = string;",
    "src/example/declarations.ts": "export type Declaration = string;",
    "src/client.ts":
      'export type { Value } from "~/example/model.pure"; export type { Declaration } from "~/example/declarations";',
  });

  assert.equal(publicationAllowed.status, 0, publicationAllowed.output);

  const publicationRejected = await inspect("server", {
    "src/example/example.ts": "export const value = 1;",
    "src/client.ts": 'export { value } from "~/example/example";',
  });

  assert.equal(publicationRejected.status, 1);
  assert.match(publicationRejected.output, /browser-publication-target: src\/client\.ts/);
});

await test("roots reject production imports of worker entrypoints and slices importing the client publication", async () => {
  const workerAllowed = await inspect("server", {
    "src/workers/core-worker.ts": "export const worker = 1;",
    "src/example/worker.test.ts":
      'import { worker } from "~/workers/core-worker"; export const check = worker;',
  });

  assert.equal(workerAllowed.status, 0, workerAllowed.output);

  const workerRejected = await inspect("server", {
    "src/workers/core-worker.ts": "export const worker = 1;",
    "src/example/helper.ts":
      'import { worker } from "~/workers/core-worker"; export const helper = worker;',
  });

  assert.equal(workerRejected.status, 1);
  assert.match(
    workerRejected.output,
    /native-composition-root-backedge: src\/example\/helper\.ts → src\/workers\/core-worker\.ts/
  );

  const clientRejected = await inspect("server", {
    "src/client.ts": "export const client = 1;",
    "src/example/helper.ts": 'import { client } from "~/client"; export const helper = client;',
  });

  assert.equal(clientRejected.status, 1);
  assert.match(
    clientRejected.output,
    /server-imports-browser-publication: src\/example\/helper\.ts → src\/client\.ts/
  );
});

await test("worker roots protect every file in the workers directory", async () => {
  const worker = "src/workers/new-worker.ts";

  const allowed = await inspect("server", {
    [worker]: "export const worker = 1;",
    "src/example/worker-boot.test.ts":
      'import { worker } from "~/workers/new-worker"; export const check = worker;',
    "src/example/worker-boot.test-fixture.ts":
      'import { worker } from "~/workers/new-worker"; export const fixture = worker;',
  });

  assert.equal(allowed.status, 0, allowed.output);

  const rejected = await inspect("server", {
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

await test("hygiene rejects test code imports and dependency cycles and allows acyclic production imports", async () => {
  const allowed = await inspect("server", {
    "src/example/helper.ts": "export const helper = 1;",
    "src/example/operations.ts": 'import { helper } from "./helper"; export const value = helper;',
    "src/example/operations.test.ts":
      'import { value } from "./operations"; export const check = value;',
  });

  assert.equal(allowed.status, 0, allowed.output);

  const testImport = await inspect("server", {
    "src/example/feature.test.ts": "export const fixture = 1;",
    "src/example/production.ts":
      'import { fixture } from "./feature.test"; export const value = fixture;',
  });

  assert.equal(testImport.status, 1);
  assert.match(testImport.output, /production-imports-test-code: src\/example\/production\.ts/);

  const cycle = await inspect("server", {
    "src/example/left.ts": 'export { value } from "./right";',
    "src/example/right.ts": 'export { value } from "./left";',
  });

  assert.equal(cycle.status, 1);
  assert.match(cycle.output, /cycle: src\/example\/left\.ts/);
});

await test("empty, incomplete and unresolved graphs cannot pass", async () => {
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

  await cases.reduce(async (previous, [files, exclude, diagnostic]) => {
    await previous;
    const result = await inspect("server", files, { exclude });
    assert.equal(result.status, 1);
    assert.match(result.output, diagnostic);
  }, Promise.resolve());
});

await test("the web command enforces feature privacy and permits feature publication", async () => {
  const files = {
    "src/app/routes.tsx":
      'import { value } from "@/features/example/feature"; export const route = value;',
    "src/features/example/feature.tsx": "export const value = 1;",
    "src/features/example/internal/value.ts": "export const value = 1;",
  };

  assert.equal((await inspect("web", files, { entrypoint: "run.mjs" })).status, 0);

  const prepared = await inspect("web", {
    ...files,
    "src/app/routes.tsx":
      'import { prepare } from "@/features/example/code"; export const route = prepare;',
    "src/features/example/code.ts":
      'export const prepare = () => import("@/features/example/internal/value");',
  });

  assert.equal(prepared.status, 0, prepared.output);

  const rejected = await inspect(
    "web",
    {
      ...files,
      "src/app/routes.tsx":
        'import { value } from "@/features/example/internal/value"; export const route = value;',
    },
    { entrypoint: "run.mjs" }
  );

  assert.equal(rejected.status, 1);
  assert.match(rejected.output, /application-imports-feature-private/);
});

await test("ordinary provider files cannot bypass transport or inference through package submodules", async () => {
  const result = await inspect("server", {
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

const mobileAllowed = async (files = {}) => {
  const result = await inspect("mobile", files);
  assert.equal(result.status, 0, result.output);
};

const mobileRejected = async (files = {}, rule = "") => {
  const result = await inspect("mobile", files);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, new RegExp(`${rule}:`));

  return result;
};

await test("mobile renders only in routes, native composition, .tsx files and .adapter.ts files", async () => {
  const expo = {
    "node_modules/expo-secure-store/index.js": "export const secure = 1;",
    "node_modules/expo-secure-store/package.json": JSON.stringify({
      name: "expo-secure-store",
      main: "index.js",
    }),
  };

  await mobileAllowed({
    ...expo,
    "src/session/secure-storage.adapter.ts":
      'import "expo-secure-store"; export const adapter = 1;',
  });

  await mobileRejected(
    {
      ...expo,
      "src/session/secure-storage.ts": 'import "expo-secure-store"; export const seam = 1;',
    },
    "behavior-runs-headlessly"
  );

  await mobileAllowed({
    "src/ui/category-tone.ts": "export const tone = 1;",
    "src/features/dashboard/contract.ts":
      'import { tone } from "@/ui/category-tone"; export const contract = tone;',
  });

  await mobileRejected(
    {
      "src/ui/theme.tsx": "export const usePalette = 1;",
      "src/features/dashboard/model.ts":
        'import { usePalette } from "@/ui/theme"; export const model = usePalette;',
    },
    "headless-avoids-tsx"
  );
});

await test("mobile keeps native composition and adapters out of headless files", async () => {
  await mobileAllowed({
    "src/session/owner.ts": "export const owner = 1;",
    "src/features/dashboard/model.ts":
      'import { owner } from "@/session/owner"; export const model = owner;',
  });

  await mobileRejected(
    {
      "src/native/app-runtime.ts": "export const runtime = 1;",
      "src/features/dashboard/model.ts":
        'import { runtime } from "@/native/app-runtime"; export const model = runtime;',
    },
    "headless-avoids-native"
  );

  await mobileAllowed({
    "src/session/secure-storage.adapter.ts": "export const adapter = 1;",
    "src/native/runtime.ts":
      'import { adapter } from "@/session/secure-storage.adapter"; export const runtime = adapter;',
  });

  await mobileRejected(
    {
      "src/session/secure-storage.adapter.ts": "export const adapter = 1;",
      "src/app/(tabs)/_layout.tsx":
        'import { adapter } from "@/session/secure-storage.adapter"; export const layout = adapter;',
    },
    "native-adapters-are-native-only"
  );
});

await test("mobile keeps development fixtures and the remote bridge out of production", async () => {
  await mobileAllowed({
    "src/commands/login-approval.fixture.ts": "export const approval = 1;",
    "src/runtime.ts":
      'import { approval } from "@/commands/login-approval.fixture"; export const runtime = approval;',
  });

  await mobileRejected(
    {
      "src/commands/login-approval.fixture.ts": "export const approval = 1;",
      "src/native/runtime.ts":
        'import { approval } from "@/commands/login-approval.fixture"; export const runtime = approval;',
    },
    "fixture-approval-stays-out-of-the-app"
  );

  await mobileAllowed({
    "src/bridge/remote.ts": "export const bridge = 1;",
    "src/native/development-bridge.ts":
      'import { bridge } from "@/bridge/remote"; export const loader = bridge;',
  });

  await mobileRejected(
    {
      "src/bridge/remote.ts": "export const bridge = 1;",
      "src/native/runtime.ts":
        'import { bridge } from "@/bridge/remote"; export const runtime = bridge;',
    },
    "bridge-only-in-development"
  );
});

await test("mobile enforces feature interfaces and shared-owner direction", async () => {
  await mobileAllowed({
    "src/features/other/model.ts": "export const model = 1;",
    "src/features/dashboard/model.ts":
      'import { model } from "@/features/other/model"; export const own = model;',
  });

  await mobileRejected(
    {
      "src/features/other/presentation.ts": "export const presentation = 1;",
      "src/features/dashboard/model.ts":
        'import { presentation } from "@/features/other/presentation"; export const own = presentation;',
    },
    "features-are-sealed"
  );

  await mobileAllowed({
    "src/transport/http.ts": "export const http = 1;",
    "src/session/owner.ts": 'import { http } from "@/transport/http"; export const owner = http;',
  });

  await mobileRejected(
    {
      "src/features/dashboard/contract.ts": "export const contract = 1;",
      "src/session/owner.ts":
        'import { contract } from "@/features/dashboard/contract"; export const owner = contract;',
    },
    "shared-owners-never-import-features"
  );

  await mobileRejected(
    {
      "src/session/contract.ts": "export const contract = 1;",
      "src/transport/http.ts":
        'import { contract } from "@/session/contract"; export const http = contract;',
    },
    "transport-sits-beneath-session"
  );
});

await test("mobile keeps the CLI, tests and private server implementation out of the app", async () => {
  await mobileAllowed({
    "src/commands/catalog.ts": "export const catalog = 1;",
    "cli/main.ts": 'import { catalog } from "@/commands/catalog"; export const main = catalog;',
  });

  await mobileRejected(
    {
      "cli/host.ts": "export const host = 1;",
      "src/runtime.ts": 'import { host } from "../cli/host"; export const runtime = host;',
    },
    "app-never-imports-the-cli"
  );

  await mobileAllowed({
    "src/session/contract.ts": "export const contract = 1;",
    "src/commands/catalog.ts":
      'import { contract } from "@/session/contract"; export const catalog = contract;',
  });

  await mobileRejected(
    {
      "test/remote-mode.test.ts": "export const testFile = 1;",
      "src/commands/catalog.ts":
        'import { testFile } from "../../test/remote-mode.test"; export const catalog = testFile;',
    },
    "production-never-imports-tests"
  );

  await mobileAllowed({
    "../server/src/client.ts": "export const client = 1;",
    "src/session/owner.ts": 'import { client } from "~/client"; export const owner = client;',
  });

  await mobileRejected(
    {
      "../server/src/user-store/user-store-runtime.ts": "export const server = 1;",
      "src/session/owner.ts":
        'import { server } from "~/user-store/user-store-runtime"; export const owner = server;',
    },
    "app-consumes-server-publication"
  );
});

await test("mobile imports across directories with @/ and keeps siblings relative", async () => {
  await mobileAllowed({
    "src/session/contract.ts": "export const contract = 1;",
    "src/session/owner.ts": 'import { contract } from "./contract"; export const owner = contract;',
    "src/features/dashboard/model.ts":
      'import { owner } from "@/session/owner"; export const model = owner;',
  });

  await mobileRejected(
    {
      "src/session/contract.ts": "export const contract = 1;",
      "src/session/owner.ts":
        'import { contract } from "@/session/contract"; export const owner = contract;',
    },
    "same-directory-import-is-relative"
  );

  await mobileRejected(
    {
      "src/session/contract.ts": "export const contract = 1;",
      "src/session/owner.ts":
        'import { contract } from "./contract"; export const owner = contract;',
      "src/features/dashboard/model.ts":
        'import { owner } from "../../session/owner"; export const model = owner;',
    },
    "cross-directory-import-is-aliased"
  );
});

await test("mobile reports a sibling relative import in a route group as cross-directory", async () => {
  const result = await inspect("mobile", {
    "src/app/(tabs)/_layout.tsx":
      'import { sibling } from "./asistente"; export const layout = sibling;',
    "src/app/(tabs)/asistente.tsx": "export const sibling = 1;",
  });

  assert.equal(result.status, 1, result.output);
  assert.match(
    result.output,
    /cross-directory-import-is-aliased: src\/app\/\(tabs\)\/_layout\.tsx/
  );
});

await test("mobile rejects cycles and unresolved imports", async () => {
  await mobileAllowed({
    "src/navigation/routes.ts": "export const routes = 1;",
    "src/navigation/navigator.ts":
      'import { routes } from "./routes"; export const navigator = routes;',
  });

  await mobileRejected(
    {
      "src/navigation/routes.ts": 'export { navigator } from "./navigator";',
      "src/navigation/navigator.ts": 'export { routes } from "./routes";',
    },
    "no-cycles"
  );

  const unresolved = await inspect("mobile", {
    "src/session/owner.ts": 'import { missing } from "./missing"; export const owner = missing;',
  });

  assert.equal(unresolved.status, 1, unresolved.output);
  assert.match(unresolved.output, /unresolved-dependency: src\/session\/owner\.ts → \.\/missing/);
});
