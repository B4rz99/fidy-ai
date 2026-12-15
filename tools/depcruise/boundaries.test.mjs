import assert from "node:assert/strict";
import test from "node:test";
import { boundaryViolations } from "./boundaries.mjs";

/** @param {string} from - Caller. @param {string} to - Exact resolved target. */
const inspect = (from, to) =>
  boundaryViolations(
    {
      modules: [
        { source: from, dependencies: [{ resolved: to }] },
        { source: to, dependencies: [] },
        { source: "cloudflare/source/contract.ts", dependencies: [] },
        { source: "cloudflare/target/contract.ts", dependencies: [] },
      ],
    },
    "/synthetic/apps/server"
  );

await test("another slice's internal file fails with slice-internal-is-private", () => {
  for (const from of [
    "cloudflare/source/runtime.ts",
    "src/shell/source/operations.ts",
    "src/core/source/operations.ts",
  ]) {
    for (const to of [
      "cloudflare/target/internal/read.ts",
      "src/shell/target/internal/read.ts",
      "src/core/target/internal/read.ts",
    ]) {
      assert.ok(
        inspect(from, to).some(
          (violation) =>
            violation.name === "slice-internal-is-private" &&
            violation.from === from &&
            violation.to === to
        ),
        `${from} must reject ${to}`
      );
    }
  }

  for (const role of ["contract", "operations", "runtime", "read"]) {
    const from = "cloudflare/source/runtime.ts";
    const to = `cloudflare/target/internal/${role}.ts`;
    assert.ok(
      inspect(from, to).some((violation) => violation.name === "slice-internal-is-private"),
      role
    );
  }
});

await test("a slice's Cloudflare code reaches its own shell and core internals", () => {
  for (const to of [
    "src/shell/ingestion/internal/capture.ts",
    "src/core/ingestion/internal/rules.ts",
    "cloudflare/ingestion/internal/state.ts",
  ]) {
    assert.deepEqual(inspect("cloudflare/ingestion/runtime.ts", to), [], to);
  }

  assert.deepEqual(
    inspect("src/whatsapp/whatsapp-runtime.ts", "src/shell/channels/whatsapp/internal/adapter.ts"),
    []
  );
  assert.deepEqual(
    inspect("src/whatsapp/whatsapp-runtime.ts", "src/core/whatsapp/internal/rules.ts"),
    []
  );
  assert.ok(
    inspect("cloudflare/ingestion/runtime.ts", "src/shell/other/internal/capture.ts").some(
      (violation) => violation.name === "slice-internal-is-private"
    )
  );
});

await test("a mirrored owner test reaches its owner's internals but no other owner's", () => {
  const from = "test/shell/source/feature.test.ts";
  assert.deepEqual(inspect(from, "src/shell/source/internal/feature.ts"), []);
  assert.ok(
    inspect(from, "src/shell/target/internal/feature.ts").some(
      (violation) => violation.name === "slice-internal-is-private"
    )
  );
  assert.deepEqual(
    inspect(
      "test/shell/channels/whatsapp/feature.test.ts",
      "src/shell/channels/whatsapp/internal/feature.ts"
    ),
    []
  );
  assert.deepEqual(
    inspect("test/core/source/feature.test.ts", "src/core/source/internal/feature.ts"),
    []
  );
});

await test("code outside a slice cannot import its internals", () => {
  for (const from of [
    "src/client.ts",
    "src/api.ts",
    "src/workers/core-worker.ts",
    "scripts/helper.ts",
    "tools/helper.mjs",
  ]) {
    assert.ok(
      inspect(from, "src/shell/example/internal/secret.ts").some(
        (violation) => violation.name === "slice-internal-is-private"
      ),
      from
    );
  }
});

await test("interface files are importable and runtime filenames carry no privacy rule", () => {
  for (const tree of ["src/core", "src/shell", "cloudflare"]) {
    const owner = `${tree}/owner`;
    const peer = `${tree}/peer`;

    for (const to of [
      `${owner}/contract.ts`,
      `${owner}/operations.ts`,
      `${owner}/runtime.ts`,
      `${owner}/rows.ts`,
    ]) {
      assert.deepEqual(inspect(`${peer}/operations.ts`, to), [], `${peer} -> ${to}`);
    }
  }

  assert.deepEqual(
    inspect("src/shell/owner/operations.ts", "src/shell/owner/internal/read.ts"),
    []
  );
  assert.deepEqual(inspect("cloudflare/source/operations.ts", "cloudflare/target/runtime.ts"), []);
  assert.ok(
    inspect("cloudflare/source/internal/runtime.ts", "cloudflare/target/internal/runtime.ts").some(
      (violation) => violation.name === "slice-internal-is-private"
    )
  );
});

await test("portable declarations cannot acquire native virtual platform types", () => {
  for (const layer of ["core", "shell"]) {
    const from = `src/${layer}/example/contract.ts`;
    assert.equal(
      inspect(from, "cloudflare:workers").some(
        (violation) => violation.name === "portable-imports-platform"
      ),
      true
    );
  }
});

await test("core imports only core", () => {
  for (const to of [
    "src/shell/example/contract.ts",
    "cloudflare/example/contract.ts",
    "src/rogue/helper.ts",
  ]) {
    assert.ok(
      inspect("src/core/example/operations.ts", to).some(
        (violation) => violation.name === "core-imports-platform"
      ),
      to
    );
  }
});

await test("repository tooling can import a slice interface", () => {
  assert.deepEqual(
    inspect("tools/email-formats/generate-runtime.ts", "src/shell/ingestion/runtime.ts"),
    []
  );
});

await test("production code cannot import test code or test support", () => {
  const recovery = "cloudflare/recovery/support-recovery.test.ts";
  const runtime = "src/outbound-http/outbound-http-runtime.ts";
  assert.deepEqual(inspect(recovery, runtime), []);
  assert.equal(
    inspect("src/workers/core-worker.ts", recovery).some(
      (violation) => violation.name === "production-imports-test-code"
    ),
    true
  );
  assert.equal(
    inspect("src/workers/core-worker.ts", "src/onboarding/consent-ingress.adapter.test.ts").some(
      (violation) => violation.name === "production-imports-test-code"
    ),
    true
  );
  assert.equal(
    inspect(
      "src/workers/core-worker.ts",
      "src/test-support/connection-worker.test-fixture.ts"
    ).some((violation) => violation.name === "production-imports-test-code"),
    true
  );
});

await test("future portable and native owners share one privacy and direction policy", () => {
  for (const tree of ["src/core", "src/shell", "cloudflare"]) {
    const owner = `${tree}/future-owner`;
    const peer = `${tree}/another-owner`;

    /** @param {string} from - Caller. @param {string} to - Resolved target. */
    const violations = (from, to) =>
      boundaryViolations(
        {
          modules: [
            { source: from, dependencies: [{ resolved: to }] },
            { source: to, dependencies: [] },
            ...[`${owner}/contract.ts`, `${peer}/contract.ts`].flatMap((source) =>
              source === from || source === to ? [] : [{ source, dependencies: [] }]
            ),
          ],
        },
        "/synthetic/apps/server"
      ).map(({ name }) => name);

    assert.deepEqual(violations(`${peer}/operations.ts`, `${owner}/contract.ts`), []);
    assert.deepEqual(violations(`${peer}/operations.ts`, `${owner}/operations.ts`), []);
    assert.deepEqual(violations(`${peer}/operations.ts`, `${owner}/runtime.ts`), []);
    assert.deepEqual(violations(`${peer}/operations.ts`, `${owner}/rows.ts`), []);
    assert.deepEqual(violations(`${owner}/operations.ts`, `${owner}/internal/read.ts`), []);
    assert.deepEqual(violations(`${owner}/contract.ts`, `${owner}/operations.ts`), []);
    assert.deepEqual(violations(`${owner}/internal/read.ts`, `${owner}/operations.ts`), []);
    assert.deepEqual(violations(`${owner}/operations.ts`, `${owner}/runtime.ts`), []);
    assert.ok(
      violations(`${peer}/operations.ts`, `${owner}/internal/read.ts`).includes(
        "slice-internal-is-private"
      )
    );
  }
});

await test("shared acceptance fixtures remain unavailable to production", () => {
  for (const { source, fixture } of [
    {
      source: "src/agent/native-turn-lifecycle.adapter.test.ts",
      fixture: "src/ai/openai.test-fixture.ts",
    },
  ]) {
    assert.equal(
      inspect("src/workers/core-worker.ts", fixture).some(
        (violation) => violation.name === "production-imports-test-code"
      ),
      true
    );
    assert.equal(inspect(source, fixture).length, 0);
  }
});
