#!/usr/bin/env bun

const serverRoot = Bun.fileURLToPath(new URL("..", import.meta.url));

const sharedKernelRoot = `${serverRoot}/src/kernel`;

const sharedKernelFiles = new Set([
  "context.pure.test.ts",
  "context.pure.ts",
  "money-format.pure.test.ts",
  "money.pure.test.ts",
  "money.pure.ts",
  "time.pure.test.ts",
  "time.pure.ts",
]);

const unexpectedSharedKernelFiles = Array.from(
  new Bun.Glob("**/*.{ts,tsx}").scanSync({ cwd: sharedKernelRoot })
).filter((file) => !sharedKernelFiles.has(file));

if (unexpectedSharedKernelFiles.length > 0) {
  throw new Error(
    "The functional-core Shared Kernel contains values beyond Money, product context, and time: " +
      unexpectedSharedKernelFiles.join(", ")
  );
}

const sharedTestSupportFiles = new Set([
  "browser-bootstrap.test-fixture.ts",
  "capacity-worker.test-fixture.ts",
  "connection-worker.test-fixture.ts",
  "credential-evidence-harness.ts",
  "crypto-harness.ts",
  "egress-guard.setup.ts",
  "egress-guard.ts",
  "egress-proxy-report.ts",
  "egress-proxy.worker.ts",
  "erasure-purge.test-fixture.ts",
  "erasure-worker.test-fixture.ts",
  "financial-client.test-fixture.ts",
  "financial-user-store.test-fixture.ts",
  "fixture-ledger.test-fixture.ts",
  "local-runtime.ts",
  "login-email-worker.test-fixture.ts",
  "outbound-http.ts",
  "recording.test-fixture.ts",
  "runtime-pool.setup.ts",
  "runtime-pool.ts",
  "settled-rows.test-fixture.ts",
  "settled-worker.test-fixture.ts",
  "signed-whatsapp.test-fixture.ts",
  "storage-forward-repair.test-fixture.ts",
  "store-image-setup.test-fixture.ts",
  "store-image.test-fixture.ts",
  "user-clock.test-fixture.ts",
  "user-store.test-fixture.ts",
  "virtual-timers.test-fixture.ts",
]);

const sharedTestSupport = Array.from(
  new Bun.Glob("**/*.ts").scanSync({ cwd: `${serverRoot}/src/test-support` })
);

const unexpectedTestSupport = sharedTestSupport.filter((file) => !sharedTestSupportFiles.has(file));

if (unexpectedTestSupport.length > 0) {
  throw new Error(
    "Shared test support is restricted to the approved shared harnesses and fixtures; owner fixtures belong beside their owner (#616): " +
      unexpectedTestSupport.join(", ")
  );
}

const sourceLandmarks = Array.from(
  new Bun.Glob("*.{ts,tsx}").scanSync({ cwd: `${serverRoot}/src` })
);

const unexpectedSourceLandmarks = sourceLandmarks.filter(
  (path) =>
    ![
      "api.ts",
      "client.ts",
      "browser-bootstrap.ts",
      "browser-transport.ts",
      "browser-http.ts",
    ].includes(path) && !path.endsWith(".d.ts")
);

if (unexpectedSourceLandmarks.length > 0) {
  throw new Error(
    "Source landmarks are restricted to browser publication, ambient declarations, and the canonical API assembly; native HTTP composition belongs under src/core-http (#615)."
  );
}
