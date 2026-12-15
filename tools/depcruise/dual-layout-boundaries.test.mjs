import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { SHELL_ORIGIN_SRC, SOURCE_COVERAGE_INCLUDE } from "../../apps/server/source-scope.mjs";
import { boundaryViolations } from "./boundaries.mjs";

const inspect = (from = "", to = "") =>
  boundaryViolations(
    {
      modules: [
        { source: from, dependencies: [{ resolved: to }] },
        { source: to, dependencies: [] },
      ],
    },
    "/synthetic/apps/server"
  ).map(({ name }) => name);

await test("a foreign slice directory cannot import another slice's internal file", () => {
  assert.ok(
    inspect("src/other/helper.ts", "src/example/internal/secret.ts").includes(
      "slice-internal-is-private"
    )
  );
  assert.deepEqual(inspect("src/example/runtime.ts", "src/example/internal/secret.ts"), []);
});

await test("a pure file imports only pure files and the pure core tree", () => {
  assert.ok(
    inspect("src/example/model.pure.ts", "src/example/example.ts").includes(
      "pure-imports-only-pure"
    )
  );
  assert.deepEqual(inspect("src/example/model.pure.ts", "src/example/rules.pure.ts"), []);
  assert.deepEqual(inspect("src/example/model.pure.ts", "src/core/example/contract.ts"), []);
  assert.deepEqual(inspect("src/core/example/operations.ts", "src/example/model.pure.ts"), []);
  assert.deepEqual(
    inspect("src/example/model.pure.ts", "../../node_modules/effect/dist/index.js"),
    []
  );
  assert.deepEqual(inspect("src/example/model.pure.ts", "src/example/taxonomy-release.json"), []);
  assert.ok(
    inspect("src/example/model.pure.ts", "../../node_modules/other/index.js").includes(
      "pure-imports-only-pure"
    )
  );
});

await test("declarations import only browser-safe declarations and pure files", () => {
  assert.ok(
    inspect("src/example/declarations.ts", "src/example/example.ts").includes(
      "declarations-import-outside-browser-safe"
    )
  );

  for (const allowed of [
    "src/example/model.pure.ts",
    "src/core/example/contract.ts",
    "src/other/declarations.ts",
    "src/shell/public-http/contract.ts",
    "src/shell/api.ts",
    "../../node_modules/effect/dist/index.js",
  ]) {
    assert.deepEqual(inspect("src/example/declarations.ts", allowed), [], allowed);
  }
});

await test("every shell-origin slice file listed for coverage exists", () => {
  for (const file of SHELL_ORIGIN_SRC) {
    assert.equal(
      existsSync(new URL(`../../apps/server/${file}`, import.meta.url)),
      true,
      `${file} is listed in source-scope.mjs but does not exist`
    );
    assert.equal(SOURCE_COVERAGE_INCLUDE.includes(file), true, file);
  }
});

await test("moved shell-origin slice files remain portable", () => {
  for (const from of SHELL_ORIGIN_SRC) {
    assert.ok(
      inspect(from, "cloudflare/example/operations.ts").includes("portable-imports-platform"),
      from
    );
  }
});
