import { it } from "@effect/vitest";
import { existsSync, watch } from "node:fs";
import { dirname } from "node:path";
import { type Cause, Deferred, Effect, Fiber, Predicate } from "effect";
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

const created = (path: string): Effect.Effect<void, Cause.UnknownError> =>
  Effect.tryPromise(
    () =>
      new Promise<void>((resolve, reject) => {
        const watcher = watch(dirname(path));

        const settle = (): void => {
          if (!existsSync(path)) return;
          watcher.close();
          resolve();
        };

        watcher.on("change", settle);
        watcher.on("error", reject);
        settle();
      })
  );

it.effect(
  "finishes interruption after the grace period when the proof subprocess ignores SIGTERM",
  () =>
    Effect.gen(function* () {
      const directory = yield* Effect.tryPromise(() =>
        import("node:fs/promises").then((fs) => fs.mkdtemp("/var/tmp/fidy-proof-command-"))
      );

      const started = `${directory}/started`;
      const terminated = `${directory}/terminated`;
      yield* Effect.gen(function* () {
        const child = yield* Effect.forkScoped(
          runProofCommand([
            process.execPath,
            "-e",
            'process.on("SIGTERM", () => Bun.write(process.argv[2], "terminated")); await Bun.write(process.argv[1], "ready"); await Bun.sleep(60000)',
            started,
            terminated,
          ])
        );

        yield* created(started);
        const interrupted = yield* Deferred.make<void>();

        const interruption = yield* Effect.forkScoped(
          Fiber.interrupt(child).pipe(Effect.andThen(Deferred.succeed(interrupted, undefined)))
        );

        yield* created(terminated);
        expect(yield* Deferred.isDone(interrupted)).toBe(false);
        yield* TestClock.adjust("2 seconds");
        yield* Fiber.join(interruption);
        expect(yield* Deferred.isDone(interrupted)).toBe(true);
      }).pipe(
        Effect.scoped,
        Effect.ensuring(
          Effect.tryPromise(() =>
            import("node:fs/promises").then((fs) =>
              fs.rm(directory, { recursive: true, force: true })
            )
          ).pipe(Effect.orDie)
        )
      );
    })
);
