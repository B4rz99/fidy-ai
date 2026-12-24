import { expect, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Option } from "effect";
import { ProcessUnavailable, type TestProcess, scopedProcess } from "../process.test-fixture";

it.live("a failed body kills a child that ignores SIGTERM and completes scoped finalizers", () =>
  Effect.gen(function* () {
    let finalized = false;
    let owned = Option.none<TestProcess>();

    const markFinalized = Effect.sync(() => {
      finalized = true;
    });

    const exit = yield* Effect.gen(function* () {
      yield* Effect.addFinalizer(() => markFinalized);

      const child = yield* scopedProcess([
        process.execPath,
        "-e",
        "process.on('SIGTERM', () => {}); process.stdout.write('ready\\n'); setInterval(() => {}, 1000);",
      ]);

      owned = Option.some(child);
      expect(Option.isSome(yield* child.read)).toBe(true);

      return yield* new ProcessUnavailable();
    }).pipe(Effect.scoped, Effect.exit);

    expect(Exit.isFailure(exit)).toBe(true);
    expect(finalized).toBe(true);
    const child = Option.getOrThrow(owned);
    expect(yield* child.exited).not.toBe(0);
    expect(Exit.isFailure(yield* Effect.exit(child.read))).toBe(true);
  })
);

it.live("interruption settles the real subprocess and releases its output reader", () =>
  Effect.gen(function* () {
    const ready = yield* Deferred.make<TestProcess>();

    const fiber = yield* Effect.gen(function* () {
      const child = yield* scopedProcess([
        process.execPath,
        "-e",
        "process.stdout.write('ready\\n'); setInterval(() => {}, 1000);",
      ]);

      const chunk = yield* child.read;
      expect(Option.isSome(chunk)).toBe(true);
      yield* Deferred.succeed(ready, child);
      yield* child.read;

      return yield* Effect.never;
    }).pipe(Effect.scoped, Effect.forkChild);

    const child = yield* Deferred.await(ready);
    yield* Fiber.interrupt(fiber);
    expect(Number.isInteger(yield* child.exited)).toBe(true);
    expect(Exit.isFailure(yield* Effect.exit(child.read))).toBe(true);
  })
);
