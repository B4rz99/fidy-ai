import assert from "node:assert/strict";
import test from "node:test";
import { boundaryViolations } from "./boundaries.mts";

/** @param {string} from - Caller. @param {string} to - Exact resolved target. */
const inspect = (from, to) =>
  boundaryViolations(
    {
      modules: [
        { source: from, dependencies: [{ resolved: to }] },
        { source: to, dependencies: [] },
      ],
    },
    "/synthetic/apps/server"
  );

/** @param {string} from - Caller. @param {string} to - Resolved target. */
const violations = (from, to) => inspect(from, to).map(({ name }) => name);

await test("privacy rejects another slice's internal file and allows the owning slice", () => {
  for (const from of [
    "src/source/runtime.ts",
    "src/other/operations.ts",
    "src/client.ts",
    "src/api.ts",
    "src/workers/core-worker.ts",
    "scripts/helper.ts",
    "tools/helper.mjs",
  ]) {
    for (const to of ["src/target/internal/read.ts", "src/target/nested/internal/read.ts"]) {
      assert.ok(
        violations(from, to).includes("slice-internal-is-private"),
        `${from} must reject ${to}`
      );
    }
  }

  for (const role of ["contract", "operations", "runtime", "read"]) {
    const from = "src/source/runtime.ts";
    const to = `src/target/internal/${role}.ts`;
    assert.ok(violations(from, to).includes("slice-internal-is-private"), role);
  }

  assert.deepEqual(inspect("src/source/runtime.ts", "src/source/internal/read.ts"), []);
  assert.deepEqual(
    inspect("src/whatsapp/whatsapp-runtime.ts", "src/whatsapp/internal/adapter.ts"),
    []
  );
  assert.deepEqual(inspect("src/whatsapp/whatsapp-runtime.ts", "src/source/internal/rules.ts"), [
    {
      name: "slice-internal-is-private",
      reason:
        "A slice's internal directories are importable only from that slice; every other production file in the slice is part of its interface.",
      from: "src/whatsapp/whatsapp-runtime.ts",
      to: "src/source/internal/rules.ts",
    },
  ]);
});

await test("privacy allows slice interfaces and runtime filenames carry no rule", () => {
  const owner = "src/owner";
  const peer = "src/peer";

  for (const to of [
    `${owner}/declarations.ts`,
    `${owner}/operations.ts`,
    `${owner}/runtime.ts`,
    `${owner}/rows.ts`,
    `${owner}/contract.ts`,
  ]) {
    assert.deepEqual(inspect(`${peer}/operations.ts`, to), [], `${peer} -> ${to}`);
  }

  assert.deepEqual(inspect("src/owner/operations.ts", "src/owner/internal/read.ts"), []);
  assert.deepEqual(inspect("src/source/operations.ts", "src/target/runtime.ts"), []);
  assert.ok(
    violations("src/source/internal/runtime.ts", "src/target/internal/runtime.ts").includes(
      "slice-internal-is-private"
    )
  );
});

await test("purity admits pure files, static JSON data and effect, and rejects other imports", () => {
  assert.ok(
    violations("src/example/model.pure.ts", "src/example/example.ts").includes(
      "pure-imports-only-pure"
    )
  );
  assert.ok(
    violations("src/example/model.pure.ts", "src/example/declarations.ts").includes(
      "pure-imports-only-pure"
    )
  );
  assert.ok(
    violations("src/example/model.pure.ts", "../../node_modules/other/index.js").includes(
      "pure-imports-only-pure"
    )
  );

  assert.deepEqual(inspect("src/example/model.pure.ts", "src/example/rules.pure.ts"), []);
  assert.deepEqual(inspect("src/example/model.pure.ts", "src/example/taxonomy-release.json"), []);
  assert.deepEqual(
    inspect("src/example/model.pure.ts", "../../node_modules/effect/dist/index.js"),
    []
  );
  assert.deepEqual(inspect("src/example/example.ts", "src/example/model.pure.ts"), []);
});

await test("browser safety allows declarations to import browser-safe targets and rejects others", () => {
  assert.ok(
    violations("src/example/declarations.ts", "src/example/example.ts").includes(
      "declarations-import-outside-browser-safe"
    )
  );
  assert.ok(
    violations("src/example/declarations.ts", "src/example/internal/secret.ts").includes(
      "declarations-import-outside-browser-safe"
    )
  );
  assert.ok(
    violations("src/example/declarations.ts", "cloudflare:workers").includes(
      "declarations-import-outside-browser-safe"
    )
  );

  for (const allowed of [
    "src/example/model.pure.ts",
    "src/example/declarations.ts",
    "src/other/declarations.ts",
    "src/observability/trace/declarations.ts",
    "src/api.ts",
    "src/example/taxonomy-release.json",
    "../../node_modules/effect/dist/index.js",
  ]) {
    assert.deepEqual(inspect("src/example/declarations.ts", allowed), [], allowed);
  }
});

await test("hygiene rejects production imports of test code and test support", () => {
  const recovery = "src/recovery/support-recovery.adapter.test.ts";
  const runtime = "src/outbound-http/outbound-http-runtime.ts";
  assert.deepEqual(inspect(recovery, runtime), []);
  assert.ok(
    violations("src/workers/core-worker.ts", recovery).includes("production-imports-test-code")
  );
  assert.ok(
    violations(
      "src/workers/core-worker.ts",
      "src/onboarding/consent-ingress.adapter.test.ts"
    ).includes("production-imports-test-code")
  );
  assert.ok(
    violations(
      "src/workers/core-worker.ts",
      "src/test-support/connection-worker.test-fixture.ts"
    ).includes("production-imports-test-code")
  );
});

await test("repository tooling can import a slice interface", () => {
  assert.deepEqual(
    inspect("tools/email-formats/generate-runtime.ts", "src/ingestion/runtime.ts"),
    []
  );
});

await test("shared acceptance fixtures remain unavailable to production", () => {
  for (const { source, fixture } of [
    {
      source: "src/agent/native-turn-lifecycle.adapter.test.ts",
      fixture: "src/ai/openai.test-fixture.ts",
    },
  ]) {
    assert.ok(
      violations("src/workers/core-worker.ts", fixture).includes("production-imports-test-code")
    );
    assert.equal(inspect(source, fixture).length, 0);
  }
});

await test("all slices share one privacy and direction policy", () => {
  const owner = "src/future-owner";
  const peer = "src/another-owner";

  assert.deepEqual(violations(`${peer}/operations.ts`, `${owner}/declarations.ts`), []);
  assert.deepEqual(violations(`${peer}/operations.ts`, `${owner}/operations.ts`), []);
  assert.deepEqual(violations(`${peer}/operations.ts`, `${owner}/runtime.ts`), []);
  assert.deepEqual(violations(`${peer}/operations.ts`, `${owner}/rows.ts`), []);
  assert.deepEqual(violations(`${owner}/operations.ts`, `${owner}/internal/read.ts`), []);
  assert.ok(
    violations(`${owner}/declarations.ts`, `${owner}/operations.ts`).includes(
      "declarations-import-outside-browser-safe"
    )
  );
  assert.deepEqual(violations(`${owner}/internal/read.ts`, `${owner}/operations.ts`), []);
  assert.deepEqual(violations(`${owner}/operations.ts`, `${owner}/runtime.ts`), []);
  assert.ok(
    violations(`${peer}/operations.ts`, `${owner}/internal/read.ts`).includes(
      "slice-internal-is-private"
    )
  );
});
