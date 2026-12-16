import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Clock, Config, Effect, Fiber, FileSystem, Schema } from "effect";
import { localMiniflare } from "~/test-support/local-runtime";
import { expect } from "vitest";
import {
  advanceTimers,
  native,
  remainingTimers,
  scheduledTimers,
  virtualTimersDeployment,
  workerManifest,
} from "~/test-support/user-store.test-fixture";

const measureTick =
  Effect.runSync(Config.String("FIDY_MEASURE_WATCHDOG").pipe(Config.withDefault("0"))) === "1";

const name = "core-maintenance-v1";

const user = (number: number): string =>
  "22530000-0000-4000-8000-" + String(number).padStart(12, "0");

const firstUsers = Array.from({ length: 256 }, (_, index) => user(index + 1));

const Ledger = Schema.Struct({
  names: Schema.Array(Schema.String),
  peak: Schema.Int,
  aborted: Schema.Int,
  cancelled: Schema.Int,
});

const fleet = Effect.fn(function* () {
  const fs = yield* FileSystem.FileSystem;
  const location = yield* fs.makeTempDirectoryScoped({ prefix: "watchdog-fleet-" });
  const fixture = yield* workerManifest("./maintenance/watchdog.test-fixture.ts");

  return Effect.fnUntraced(function* (
    mode: string,
    deployment: Readonly<Record<string, string>> = {}
  ) {
    const runtime = yield* Effect.acquireRelease(
      Effect.sync(() =>
        localMiniflare({
          resourcePersistencePath: location,
          unsafeInspectDurableObjects: true,
          workers: [
            {
              config: {
                name: "watchdog",
                type: "worker",
                compatibilityDate: "2026-09-08",
                compatibilityFlags: ["nodejs_compat"],
                manifest: {
                  mainModule: "entry.mjs",
                  modules: {
                    ...fixture.modules,
                    "entry.mjs": {
                      type: "esm",
                      contents: "export {WatchdogFixture} from './index.mjs'; export default {};",
                    },
                  },
                },

                exports: { WatchdogFixture: { type: "durable-object", storage: "sqlite" } },
                env: {
                  MAINTENANCE: {
                    type: "durable-object",
                    worker: "watchdog",
                    exportName: "WatchdogFixture",
                  },
                  CF_VERSION_METADATA: { type: "version-metadata" },
                  SQLITE_STORE_CAPACITY_BYTES: { type: "text", value: "1000000000" },
                  MODE: { type: "text", value: mode },
                  ...Object.fromEntries(
                    Object.entries(deployment).map(([key, value]) => [
                      key,
                      { type: "text" as const, value },
                    ])
                  ),
                },
              },
            },
          ],
        })
      ),
      (instance) => native(() => instance.dispose())
    );

    const namespace = yield* native(() =>
      runtime.getDurableObjectNamespace("MAINTENANCE", "watchdog")
    );

    const owner = (): ReturnType<typeof namespace.getByName> => namespace.getByName(name);
    yield* native(() => owner().fetch("https://store.invalid/release-readiness"));

    const storage = yield* native(() =>
      runtime.unsafeGetDurableObjectStorage("watchdog", "WatchdogFixture", { name })
    );

    return {
      owner,
      held: (count: number): Effect.Effect<void> =>
        native(() => owner().fetch(`https://fixture.invalid/held?atLeast=${count}`)).pipe(
          Effect.asVoid
        ),
      exec: (
        ...args: Parameters<typeof storage.exec>
      ): Effect.Effect<Awaited<ReturnType<typeof storage.exec>>> =>
        native(() => storage.exec(...args)),
      tick: (scheduled: number): Effect.Effect<number> =>
        native(() =>
          owner().fetch("https://maintenance.invalid/watchdog", {
            method: "POST",
            headers: { "x-maintenance-scheduled-at": String(scheduled) },
          })
        ).pipe(Effect.map((response) => response.status)),
      ledger: native(() =>
        owner()
          .fetch("https://fixture.invalid/ledger")
          .then((response) => response.json())
      ).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Ledger))),
    };
  });
});

const probeTimeoutMs = 900;

const probeBudgetMs = 1000;

type Fleet = Effect.Success<ReturnType<Effect.Success<ReturnType<typeof fleet>>>>;

const stalledTick = Effect.fnUntraced(function* (
  fixture: Fleet,
  { scheduled, held }: Readonly<{ scheduled: number; held: number }>
) {
  const owner = fixture.owner();
  const ticking = yield* Effect.exit(fixture.tick(scheduled)).pipe(Effect.forkChild);
  yield* fixture.held(held);
  yield* remainingTimers(owner)({ count: 1, minDelay: probeTimeoutMs, maxDelay: probeTimeoutMs });
  yield* advanceTimers(owner)(probeTimeoutMs);

  const settling = yield* ticking.pipe(
    Fiber.await,
    Effect.as(false),
    Effect.raceFirst(
      scheduledTimers(owner)({ count: 1, minDelay: 1, maxDelay: probeBudgetMs }).pipe(
        Effect.as(true)
      )
    )
  );

  if (settling) yield* advanceTimers(owner)(probeBudgetMs);

  return yield* Fiber.join(ticking);
});

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  test.effect("wakes only unseeded and overdue UserStores", () =>
    Effect.gen(function* () {
      const create = yield* fleet();
      const fixture = yield* create("freshness");
      const start = yield* Clock.currentTimeMillis;
      const shared = ["directory-v1", "pricing", "erasure-registry-v1"];

      yield* fixture.exec(
        "INSERT INTO lifetime_registry(user_id,recovery_seeded) VALUES(?,0),(?,1),(?,1)",
        user(1),
        user(3),
        user(4)
      );
      yield* fixture.exec(
        "INSERT INTO user_recovery VALUES(?,?,?,1),(?,?,?,1)",
        user(3),
        user(3),
        start,
        user(4),
        user(4),
        start + 120000
      );
      expect(yield* fixture.tick(start)).toBe(204);
      const first = yield* fixture.ledger;
      expect(first.names).toEqual([...shared, user(1), user(3)]);

      yield* fixture.exec("UPDATE watchdog_progress SET minute=minute-1");
      expect(yield* fixture.tick(start + 60000)).toBe(204);
      const second = yield* fixture.ledger;
      expect(second.names.slice(first.names.length)).toEqual(shared.slice(1));

      yield* fixture.exec("UPDATE watchdog_progress SET minute=minute-1");
      expect(yield* fixture.tick(start + 120000)).toBe(204);
      expect((yield* fixture.ledger).names.slice(second.names.length)).toEqual([
        ...shared.slice(1),
        user(4),
      ]);
      expect(yield* fixture.exec("SELECT user_id FROM user_recovery")).toEqual([]);
    })
  );

  test.effect(
    "reconstructs mid-traversal, isolates a lost reply and a failed owner, and wraps to registrations behind the cursor",
    () =>
      Effect.gen(function* () {
        const create = yield* fleet();
        const scheduled = yield* Clock.currentTimeMillis;
        yield* Effect.scoped(
          Effect.gen(function* () {
            const fixture = yield* create("lost");
            yield* fixture.exec(
              "WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i<257) INSERT INTO lifetime_registry(user_id) SELECT printf('22530000-0000-4000-8000-%012d',i) FROM ids"
            );
            expect(yield* fixture.tick(scheduled)).toBe(204);
            const ledger = yield* fixture.ledger;
            expect(ledger.names.slice(0, 3)).toEqual([
              "directory-v1",
              "pricing",
              "erasure-registry-v1",
            ]);
            expect(ledger.names.slice(3)).toEqual(firstUsers);
            expect(ledger.peak).toBe(5);
            expect(ledger.aborted).toBe(1);
            expect(
              yield* fixture.exec(
                "SELECT attempted,observed,failed,unknown,repaired,wraps FROM watchdog_progress"
              )
            ).toEqual([
              { attempted: 259, observed: 257, failed: 1, unknown: 1, repaired: 0, wraps: 0 },
            ]);
          })
        );
        const fixture = yield* create("fast");
        expect(yield* fixture.tick(scheduled)).toBe(204);
        expect((yield* fixture.ledger).names).toHaveLength(0);
        yield* fixture.exec(
          "INSERT INTO lifetime_registry(user_id) VALUES(?),(?)",
          user(0),
          user(258)
        );
        yield* fixture.exec("UPDATE watchdog_progress SET minute=minute-1");
        expect(yield* fixture.tick(scheduled + 60000)).toBe(204);
        expect((yield* fixture.ledger).names.slice(3)).toEqual([user(257), user(258)]);
        yield* fixture.exec("UPDATE watchdog_progress SET minute=minute-1");
        expect(yield* fixture.tick(scheduled + 120000)).toBe(204);
        expect((yield* fixture.ledger).names.slice(8, 10)).toEqual([user(0), user(1)]);
      })
  );
  test.effect("stops admission when an unexpected response body cannot finish cancellation", () =>
    Effect.gen(function* () {
      const create = yield* fleet();
      const fixture = yield* create("held-body");
      yield* fixture.exec(
        "INSERT INTO lifetime_registry(user_id) VALUES(?),(?),(?)",
        user(1),
        user(2),
        user(3)
      );
      const start = yield* Clock.currentTimeMillis;
      expect(yield* Effect.exit(fixture.tick(start)).pipe(Effect.map((exit) => exit._tag))).toBe(
        "Failure"
      );
      const elapsed = (yield* Clock.currentTimeMillis) - start;
      expect(elapsed).toBeLessThan(1600);
      expect(
        yield* fixture.exec(
          "SELECT cursor,halt,admitted,attempted,observed,unknown,failed FROM watchdog_progress"
        )
      ).toEqual([
        {
          cursor: user(2),
          halt: "cleanup",
          admitted: 5,
          attempted: 5,
          observed: 3,
          unknown: 1,
          failed: 1,
        },
      ]);
      yield* fixture.exec("UPDATE watchdog_progress SET minute=minute-1");
      expect(yield* fixture.tick(start + 60000)).toBe(204);
      expect((yield* fixture.ledger).names.slice(3)).toEqual([user(3)]);
    })
  );
  test.effect(
    "covers 1,000 Users in successive five-minute windows with a permanently stalled fixed owner",
    () =>
      Effect.gen(function* () {
        const create = yield* fleet();
        const fixture = yield* create("held-fixed", virtualTimersDeployment({ minDelay: 1 }));
        yield* fixture.exec(
          "WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i<1000) INSERT INTO lifetime_registry(user_id) SELECT printf('22530000-0000-4000-8000-%012d',i) FROM ids"
        );
        const start = yield* Clock.currentTimeMillis;

        yield* Effect.forEach(
          Array.from({ length: 10 }, (_, minute) => minute),
          Effect.fnUntraced(function* (minute) {
            yield* fixture.exec("UPDATE watchdog_progress SET minute=minute-1");

            const result = yield* stalledTick(fixture, {
              scheduled: start + minute * 60000,
              held: minute + 1,
            });

            expect(result._tag).toBe("Failure");
            const ends = [2, 258, 514, 770, 0, 256, 512, 768, 0, 256];
            const counts = [2, 256, 256, 256, 230, 256, 256, 256, 232, 256];
            const end = ends[minute];
            expect(
              yield* fixture.exec(
                "SELECT cursor,halt,attempted,unknown,wraps,defer_fixed FROM watchdog_progress"
              )
            ).toEqual([
              {
                cursor: end === 0 || end === undefined ? "" : user(end),
                halt: "cleanup",
                attempted: (counts[minute] ?? 0) + 3,
                unknown: 1,
                wraps: Number(minute >= 4) + Number(minute >= 8),
                defer_fixed: 1,
              },
            ]);
          }),
          { discard: true }
        );
      })
  );
  test.effect("attempts every individual User in each rolling five-minute window", () =>
    Effect.gen(function* () {
      const create = yield* fleet();
      const fixture = yield* create("fast");
      yield* fixture.exec(
        "WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i<1000) INSERT INTO lifetime_registry(user_id) SELECT printf('22530000-0000-4000-8000-%012d',i) FROM ids"
      );
      const start = yield* Clock.currentTimeMillis;
      const windows: string[][] = [];
      let offset = 0;

      yield* Effect.forEach(
        Array.from({ length: 10 }, (_, minute) => minute),
        Effect.fnUntraced(function* (minute) {
          yield* fixture.exec("UPDATE watchdog_progress SET minute=minute-1");
          expect(yield* fixture.tick(start + minute * 60000)).toBe(204);
          const ledger = yield* fixture.ledger;
          const names = ledger.names.slice(offset);
          offset = ledger.names.length;
          expect(names.slice(0, 3)).toEqual(["directory-v1", "pricing", "erasure-registry-v1"]);
          expect(names.length).toBeLessThanOrEqual(259);
          expect(ledger.peak).toBe(5);
          windows.push(names.slice(3));
        }),
        { discard: true }
      );

      expect(
        windows.slice(4).map((_, index) => new Set(windows.slice(index, index + 5).flat()).size)
      ).toEqual([1000, 1000, 1000, 1000, 1000, 1000]);
    })
  );

  test.effect.runIf(measureTick)("bounds a tick under sustained slow reply cleanup", () =>
    Effect.gen(function* () {
      const create = yield* fleet();
      const fixture = yield* create("slow-cleanup");
      yield* fixture.exec(
        "WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i<256) INSERT INTO lifetime_registry(user_id) SELECT printf('22530000-0000-4000-8000-%012d',i) FROM ids"
      );
      const start = yield* Clock.currentTimeMillis;
      expect(yield* fixture.tick(start)).toBe(204);
      const elapsed = (yield* Clock.currentTimeMillis) - start;
      const ledger = yield* fixture.ledger;

      const counts = yield* fixture.exec(
        "SELECT admitted,attempted,observed,failed,unknown,repaired,wraps FROM watchdog_progress"
      );

      yield* Effect.logInfo({ elapsed, peak: ledger.peak, aborted: ledger.aborted, counts });
      const [result] = yield* fixture.exec("SELECT halt FROM watchdog_progress");
      expect(result?.["halt"]).toBe("deadline");
      expect(elapsed).toBeGreaterThan(53000);
      expect(ledger.names.length).toBeLessThan(259);
      expect(elapsed).toBeLessThan(56000);
      expect(ledger.peak).toBe(5);
      expect(ledger.aborted).toBe(ledger.names.length);
      expect(counts).toEqual([
        {
          admitted: ledger.names.length,
          attempted: ledger.names.length,
          observed: 0,
          failed: 0,
          unknown: ledger.names.length,
          repaired: 0,
          wraps: 0,
        },
      ]);
    })
  );
});
