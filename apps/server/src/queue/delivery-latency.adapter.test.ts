import { type Cause, Config, Effect, Schema, type Scope } from "effect";
import type { Miniflare } from "miniflare";
import { localMiniflare } from "~/test-support/local-runtime";
import { expect, it } from "vitest";

const measure =
  Effect.runSync(Config.String("INFRA_PERFORMANCE_MEASURE").pipe(Config.withDefault("0"))) === "1";

const measurement = Schema.fromJsonString(
  Schema.Struct({
    batchTimeoutSeconds: Schema.Int,
    elapsedMs: Schema.Finite,
    deliveries: Schema.Int,
  })
);

const sparseRuntime = (batchTimeoutSeconds: number): Effect.Effect<Miniflare, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(() => localMiniflare({
          workers: [
            {
              config: {
                name: "sparse-queue-proof",
                type: "worker",
                compatibilityDate: "2026-09-08",
                env: {
                  RESULT: { type: "kv", id: "sparse-queue-timing" },
                  WORK: { type: "queue", name: "sparse-work" },
                  DELIVERED: {
                    type: "durable-object",
                    worker: "sparse-queue-proof",
                    exportName: "Delivered",
                  },
                },
                exports: { Delivered: { type: "durable-object", storage: "sqlite" } },
                triggers: [
                  {
                    type: "queue",
                    name: "sparse-work",
                    maxBatchSize: 10,
                    maxBatchTimeout: batchTimeoutSeconds,
                    maxRetries: 3,
                  },
                ],
                manifest: {
                  mainModule: "index.mjs",
                  modules: {
                    "index.mjs": {
                      type: "esm",
                      contents: `import { DurableObject } from "cloudflare:workers";
  export class Delivered extends DurableObject {
    delivered = Promise.withResolvers();
    async fetch(request) {
      if (request.method === "PUT") { this.delivered.resolve(); return new Response(null,{status:204}); }
      await this.delivered.promise; return new Response(null,{status:200});
    }
  }
  export default {
    async fetch(request, env) {
      if (new URL(request.url).pathname === "/delivered") return env.DELIVERED.getByName("proof").fetch("https://proof/delivered");
      await env.WORK.send({version:1}); return new Response(null,{status:202});
    },
    async queue(batch, env) {
      await Promise.all(batch.messages.map(message => env.RESULT.put(message.id,'delivered')));
      batch.ackAll();
      await env.DELIVERED.getByName("proof").fetch("https://proof/delivered", { method: "PUT" });
    }
  };`,
                    },
                  },
                },
              },
            },
          ],
        })
    ),
    (runtime) => Effect.tryPromise(() => runtime.dispose()).pipe(Effect.orDie)
  );

const awaitDelivery = (
  runtime: Miniflare,
  result: Awaited<ReturnType<Miniflare["getKVNamespace"]>>
): Effect.Effect<number, Cause.UnknownError> =>
  Effect.tryPromise(() => runtime.dispatchFetch("http://proof/delivered")).pipe(
    Effect.andThen(Effect.tryPromise(() => result.list())),
    Effect.map(({ keys }) => keys.length)
  );

const measureDelivery = Effect.fnUntraced(function* (batchTimeoutSeconds: number) {
  const runtime = yield* sparseRuntime(batchTimeoutSeconds);
  const result = yield* Effect.tryPromise(() => runtime.getKVNamespace("RESULT"));
  const started = performance.now();
  expect(
    (yield* Effect.tryPromise(() => runtime.dispatchFetch("http://proof/", { method: "POST" })))
      .status
  ).toBe(202);
  const deliveries = yield* awaitDelivery(runtime, result);
  const elapsedMs = performance.now() - started;

  const encoded = yield* Schema.encodeEffect(measurement)({
    batchTimeoutSeconds,
    elapsedMs,
    deliveries,
  });

  yield* Effect.sync(() => process.stdout.write(`INFRA_QUEUE_LATENCY ${encoded}\n`));

  return { deliveries, elapsedMs };
}, Effect.scoped);

it.skipIf(!measure)("measures sparse native Queue delivery without waiting for a full batch", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const [batched, sparse] = yield* Effect.all([measureDelivery(5), measureDelivery(0)]);
      expect([batched.deliveries, sparse.deliveries]).toEqual([1, 1]);
      expect(batched.elapsedMs).toBeGreaterThanOrEqual(4500);
      expect(sparse.elapsedMs).toBeLessThan(2000);
    })
  )
);
