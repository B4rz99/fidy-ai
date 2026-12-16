import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Predicate } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";
import { runProofCommand } from "./proof-command";

it.live("collects both proof output pipes and the actual exit", () =>
  Effect.gen(function* () {
    const result = yield* runProofCommand([
      process.execPath,
      "-e",
      'console.log("proof"); console.error("diagnostic"); process.exit(3)',
    ]);

    expect(result).toEqual({ stdout: "proof\n", stderr: "diagnostic\n", exitCode: 3 });
  })
);

it.live("refuses oversized proof output without retaining foreign diagnostic text", () =>
  Effect.gen(function* () {
    const failure = yield* runProofCommand([
      process.execPath,
      "-e",
      'process.stdout.write("x".repeat(1048577)); await Bun.sleep(60000)',
    ]).pipe(Effect.flip);

    expect(Predicate.isTagged(failure, "ProofCommandFailed")).toBe(true);
    expect(failure).toMatchObject({ reason: "output" });
    expect(String(failure)).not.toContain("xxxxx");
  })
);

const childSignals = Effect.gen(function* () {
  const started = yield* Deferred.make<void>();
  const terminated = yield* Deferred.make<void>();

  const server = yield* Effect.acquireRelease(
    Effect.sync(() =>
      Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request): Promise<Response> =>
          Effect.runPromise(
            Deferred.succeed(
              new URL(request.url).pathname === "/started" ? started : terminated,
              undefined
            ).pipe(Effect.as(new Response(null, { status: 204 })))
          ),
      })
    ),
    (server) => Effect.tryPromise(() => server.stop(true)).pipe(Effect.orDie)
  );

  return { origin: server.url.origin, started, terminated };
});

it.effect(
  "finishes interruption after the grace period when the proof subprocess ignores SIGTERM",
  () =>
    Effect.gen(function* () {
      const { origin, started, terminated } = yield* childSignals;

      const child = yield* Effect.forkScoped(
        runProofCommand([
          process.execPath,
          "-e",
          'process.on("SIGTERM", () => fetch(process.argv[1] + "/terminated")); await fetch(process.argv[1] + "/started"); await Bun.sleep(60000)',
          origin,
        ])
      );

      yield* Deferred.await(started);
      const interrupted = yield* Deferred.make<void>();

      const interruption = yield* Effect.forkScoped(
        Fiber.interrupt(child).pipe(Effect.andThen(Deferred.succeed(interrupted, undefined)))
      );

      yield* Deferred.await(terminated);
      expect(yield* Deferred.isDone(interrupted)).toBe(false);
      yield* TestClock.adjust("2 seconds");
      yield* Fiber.join(interruption);
      expect(yield* Deferred.isDone(interrupted)).toBe(true);
    })
);
