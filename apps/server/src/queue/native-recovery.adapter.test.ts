import { it } from "@effect/vitest";
import { Clock, Config, Effect, Schema } from "effect";
import { settledRows } from "~/test-support/user-store.test-fixture";
import type { Miniflare } from "miniflare";
import { localMiniflare } from "~/test-support/local-runtime";
import { expect } from "vitest";

const userId = "10000000-0000-4000-8000-000000000001";

const identity = (index: number): string =>
  `20000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`;

type Store = Awaited<ReturnType<Miniflare["unsafeGetDurableObjectStorage"]>>;

const count = (db: Store, table: string): Promise<number> =>
  db.exec(`SELECT count(*) AS n FROM ${table}`).then((rows) => Number(rows[0]?.n));

type Recorder = Parameters<typeof settledRows>[0];

const waitForCount = Effect.fn(function* (
  recorder: Recorder,
  table: "handoffs" | "dead_letters" | "deliveries",
  expected: number
) {
  yield* settledRows(recorder, `SELECT 1 WHERE (SELECT count(*) FROM ${table})>=?`, expected);
});

const queueMeasurement = Schema.fromJsonString(
  Schema.Struct({
    scenario: Schema.Literal("native-queue-recovery"),
    backlog: Schema.Int,
    deliveries: Schema.Int,
    deadLetters: Schema.Int,
    elapsedMs: Schema.Finite,
    handoffP50Ms: Schema.Finite,
    handoffP95Ms: Schema.Finite,
    handoffP99Ms: Schema.Finite,
  })
);

const recoverBacklog = Effect.fn(function* (
  contents: string,
  backlog: number,
  measureQueueGrowth: boolean
) {
  const runtime = yield* Effect.acquireRelease(
    Effect.sync(() => localMiniflare({
          unsafeInspectDurableObjects: true,
          workers: [
            {
              config: {
                name: "native-recovery-proof",
                type: "worker",
                compatibilityDate: "2026-09-08",
                exports: { QueueRecorder: { type: "durable-object", storage: "sqlite" } },
                env: {
                  OWNER: {
                    type: "durable-object",
                    worker: "native-recovery-proof",
                    exportName: "QueueRecorder",
                  },
                  WORK: { type: "queue", name: "recovery-work" },
                },
                triggers: [
                  {
                    type: "queue",
                    name: "recovery-work",
                    deadLetterQueue: "recovery-dead",
                    maxBatchSize: 10,
                    maxBatchTimeout: 0,
                    maxConcurrency: 1,
                    maxRetries: 3,
                    retryDelay: 0,
                  },
                  {
                    type: "queue",
                    name: "recovery-dead",
                    maxBatchSize: 10,
                    maxBatchTimeout: 0,
                  },
                ],
                manifest: {
                  mainModule: "index.mjs",
                  modules: { "index.mjs": { contents, type: "esm" } },
                },
              },
            },
          ],
        })
    ),
    (value) => Effect.tryPromise(() => value.dispose()).pipe(Effect.orDie)
  );

  const db = yield* Effect.tryPromise(() =>
    runtime.unsafeGetDurableObjectStorage("native-recovery-proof", "QueueRecorder", {
      name: userId,
    })
  );

  const recorder = (yield* Effect.tryPromise(() =>
    runtime.getDurableObjectNamespace("OWNER", "native-recovery-proof")
  )).getByName(userId);

  const now = yield* Clock.currentTimeMillis;
  yield* Effect.tryPromise(() =>
    db.exec(
      "CREATE TABLE statement_submissions(id TEXT PRIMARY KEY,user_id TEXT NOT NULL,status TEXT NOT NULL,retention_expires_at_ms INTEGER NOT NULL,queued_at_ms INTEGER); CREATE TABLE blocked(id TEXT PRIMARY KEY); CREATE TABLE handoffs(id TEXT PRIMARY KEY,completed_at_ms INTEGER NOT NULL); CREATE TABLE deliveries(id TEXT,attempt INTEGER); CREATE TABLE dead_letters(id TEXT PRIMARY KEY,attempt INTEGER)"
    )
  );
  yield* Effect.tryPromise(() =>
    db.exec(
      "WITH RECURSIVE entries(n) AS(VALUES(1) UNION ALL SELECT n+1 FROM entries WHERE n<?) INSERT INTO statement_submissions(id,user_id,status,retention_expires_at_ms) SELECT printf('20000000-0000-4000-8000-%012d',n),?,'queued',? FROM entries",
      backlog,
      userId,
      now + 600000
    )
  );
  yield* Effect.tryPromise(() => db.exec("INSERT INTO blocked VALUES(?)", identity(4)));
  const started = performance.now();
  expect(
    (yield* Effect.tryPromise(() =>
      runtime.dispatchFetch("http://proof/replay", { method: "POST" })
    )).status
  ).toBe(202);
  yield* waitForCount(recorder, "handoffs", backlog - 1);
  yield* waitForCount(recorder, "dead_letters", 10);
  expect(yield* Effect.tryPromise(() => count(db, "dead_letters"))).toBe(10);
  expect(yield* Effect.tryPromise(() => count(db, "deliveries"))).toBe(backlog + 30);
  expect(
    yield* Effect.tryPromise(() =>
      db.exec("SELECT MAX(attempt) AS attempt FROM deliveries WHERE id = ?", identity(4))
    )
  ).toEqual([{ attempt: 4 }]);
  expect(
    yield* Effect.tryPromise(() => db.exec("SELECT id FROM dead_letters WHERE id = ?", identity(4)))
  ).toEqual([{ id: identity(4) }]);
  yield* Effect.tryPromise(() => db.exec("DELETE FROM blocked"));
  expect(
    (yield* Effect.tryPromise(() =>
      runtime.dispatchFetch("http://proof/replay", { method: "POST" })
    )).status
  ).toBe(202);
  yield* waitForCount(recorder, "handoffs", backlog);
  yield* waitForCount(recorder, "deliveries", 2 * backlog + 30);
  expect(yield* Effect.tryPromise(() => count(db, "handoffs"))).toBe(backlog);
  expect(performance.now() - started).toBeLessThan(40_000);

  if (measureQueueGrowth) {
    const rows = yield* Effect.tryPromise(() =>
      db.exec(
        "SELECT h.completed_at_ms-s.queued_at_ms AS delay FROM handoffs h JOIN statement_submissions s ON h.id=s.id ORDER BY delay"
      )
    );

    const delays = yield* Schema.decodeUnknownEffect(
      Schema.Array(Schema.Struct({ delay: Schema.Finite }))
    )(rows);

    const quantile = (fraction: number): number =>
      delays[Math.ceil(delays.length * fraction) - 1]?.delay ?? 0;

    const encoded = yield* Schema.encodeEffect(queueMeasurement)({
      scenario: "native-queue-recovery",
      backlog,
      deliveries: yield* Effect.tryPromise(() => count(db, "deliveries")),
      deadLetters: yield* Effect.tryPromise(() => count(db, "dead_letters")),
      elapsedMs: performance.now() - started,
      handoffP50Ms: quantile(0.5),
      handoffP95Ms: quantile(0.95),
      handoffP99Ms: quantile(0.99),
    });

    yield* Effect.sync(() => process.stdout.write(`INFRA_QUEUE ${encoded}\n`));
  }
});

it.live(
  "recovers a native Queue backlog despite local batch retries without duplicate handoffs",
  () =>
    Effect.gen(function* () {
      const measureQueueGrowth =
        (yield* Config.String("INFRA_PERFORMANCE_MEASURE").pipe(Config.withDefault("0"))) === "1";

      const built = yield* Effect.tryPromise(() =>
        Bun.build({
          entrypoints: [new URL("./recovery-worker.fixture.ts", import.meta.url).pathname],
          target: "browser",
          external: ["cloudflare:workers"],
        })
      );

      const output = built.outputs[0];

      if (!built.success || output === undefined) throw new Error("Queue proof bundle failed");
      const contents = yield* Effect.tryPromise(() => output.text());

      yield* Effect.forEach(
        measureQueueGrowth ? [10, 100, 1000] : [100],
        (backlog) => recoverBacklog(contents, backlog, measureQueueGrowth),
        { discard: true }
      );
    }).pipe(Effect.scoped)
);
