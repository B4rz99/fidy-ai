import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Clock, Effect } from "effect";
import { type Recording, recording } from "~/test-support/recording.test-fixture";
import type { Miniflare } from "miniflare";
import { expect } from "vitest";
import {
  native,
  nativeBrowserPlatform,
  nativeUserPlatform,
  settledCount,
} from "~/test-support/user-store.test-fixture";

const user = "22530000-0000-4000-8000-000000000001";

const coveredUser = "22550000-0000-4000-8000-000000000088";

type MaintenanceStorage = Awaited<ReturnType<Miniflare["unsafeGetDurableObjectStorage"]>>;

type MaintenanceNamespace = Awaited<ReturnType<Miniflare["getDurableObjectNamespace"]>>;

const coverageAt = (
  registry: MaintenanceStorage,
  maintenanceNamespace: MaintenanceNamespace,
  logs: Recording<string>
): ((coverage: readonly [number, string]) => Effect.Effect<void>) =>
  Effect.fnUntraced(function* ([age, severity]: readonly [number, string]) {
    const now = yield* Clock.currentTimeMillis;
    const logged = logs.items.length;
    yield* native(() =>
      registry.exec(
        "UPDATE lifetime_registry SET registered_ms=?,observed_ms=0 WHERE user_id=?",
        now - age,
        coveredUser
      )
    );
    yield* native(() =>
      registry.exec(
        "UPDATE watchdog_progress SET minute=-1,scheduled=-1,started_ms=?,wrapped_at=?,cursor=?",
        now - age,
        now,
        coveredUser
      )
    );

    const tick = yield* native(() =>
      maintenanceNamespace
        .getByName("core-maintenance-v1")
        .fetch("https://maintenance.invalid/watchdog", {
          method: "POST",
          headers: { "x-maintenance-scheduled-at": String(now) },
        })
    );

    expect(tick.status).toBe(204);

    const coverage =
      "fidy.operational component=watchdog operation=coverage state=wrapped severity=" + severity;

    yield* native(() =>
      logs.until((lines) => lines.slice(logged).some((line) => line.includes(coverage)))
    );
  });

const maintenance = Effect.fn(function* (runtime: Miniflare) {
  const namespace = yield* native(() => runtime.getDurableObjectNamespace("MAINTENANCE", "core"));

  return namespace.getByName("core-maintenance-v1");
});

const restrictedSweepSignals = [
  "fidy.operational component=sqlite operation=directory state=restricted severity=critical",
  "fidy.operational component=inspection-coverage operation=ownerInspections state=complete",
];

const reportsRestrictedSweep = (lines: ReadonlyArray<string>): boolean =>
  restrictedSweepSignals.every((signal) => lines.some((line) => line.includes(signal)));

const earliestDueCoverage = Effect.gen(function* () {
  const logs = recording<string>();
  const runtime = yield* (yield* nativeBrowserPlatform)(undefined, logs);
  const executor = yield* maintenance(runtime);
  const now = yield* Clock.currentTimeMillis;
  yield* native(() => executor.fetch("https://store.invalid/release-readiness"));

  const registry = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "Maintenance", { name: "core-maintenance-v1" })
  );

  const statements = [
    [
      "INSERT INTO lifetime_registry(user_id,erasure_reference,retired,recovery_seeded) VALUES('retired','case',1,1),('earliest',NULL,0,1),('later',NULL,0,1)",
    ],
    [
      "INSERT INTO user_recovery VALUES('retired','a',?,0),('earliest','b',?,0),('later','c',?,0)",
      now - 1200000,
      now - 400000,
      now - 100000,
    ],
    ["UPDATE watchdog_progress SET started_ms=?1,wrapped_at=?1,cursor='retired'", now],
  ] as const;

  yield* Effect.forEach(
    statements,
    ([statement, ...values]) => native(() => registry.exec(statement, ...values)),
    { discard: true }
  );
  yield* native(() =>
    executor.fetch("https://maintenance.invalid/watchdog", {
      method: "POST",
      headers: { "x-maintenance-scheduled-at": String(now) },
    })
  );

  const isCoverage = (line: string): boolean =>
    line.includes("fidy.operational component=watchdog operation=coverage");

  yield* native(() => logs.until((lines) => lines.some(isCoverage)));
  expect(logs.items.filter(isCoverage)).toEqual([expect.stringContaining("severity=warning")]);
});

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  test.effect(
    "coalesces overlapping ticks, recovers committed work through a missing User alarm and reports unavailable owners",
    () =>
      Effect.gen(function* () {
        const start = yield* nativeUserPlatform;
        const runtime = yield* start();
        const executor = yield* maintenance(runtime);
        const users = yield* native(() => runtime.getDurableObjectNamespace("USER_STORE", "core"));
        const now = yield* Clock.currentTimeMillis;
        yield* native(() => users.getByName(user).fetch("https://user.invalid/transactions"));

        const local = yield* native(() =>
          runtime.unsafeGetDurableObjectStorage("core", "UserStore", { name: user })
        );

        expect(
          (yield* native(() =>
            executor.fetch("https://maintenance.invalid/lifetime/register", {
              method: "POST",
              headers: { "fidy-user-id": user, "fidy-registration-issued-ms": String(now) },
            })
          )).status
        ).toBe(204);
        yield* native(() =>
          local.exec(
            "INSERT INTO users(id,service_market,locale,time_zone,created_at_ms,lifetime_registered) VALUES (?,'CO','es-CO','America/Bogota',0,1)",
            user
          )
        );
        yield* native(() =>
          local.exec(
            "INSERT INTO canonical_request_receipts VALUES (?,?, 'transactions.createTransaction',?,0,200,NULL)",
            user,
            "a".repeat(64),
            "b".repeat(64)
          )
        );

        const registry = yield* native(() =>
          runtime.unsafeGetDurableObjectStorage("core", "Maintenance", {
            name: "core-maintenance-v1",
          })
        );

        yield* native(() =>
          registry.exec("INSERT INTO user_recovery VALUES(?,?,?,1)", user, user, now)
        );

        const tick = (): ReturnType<typeof executor.fetch> =>
          executor.fetch("https://maintenance.invalid/watchdog", {
            method: "POST",
            headers: { "x-maintenance-scheduled-at": String(now) },
          });

        const responses = yield* native(() => Promise.all([tick(), tick()]));
        expect(responses.map((response) => response.status)).toEqual([204, 204]);

        expect(
          yield* native(() =>
            registry.exec(
              "SELECT attempted,observed,failed,unsupported,unknown,repaired,wraps FROM watchdog_progress"
            )
          )
        ).toEqual([
          {
            attempted: 4,
            observed: 4,
            failed: 0,
            unsupported: 0,
            unknown: 0,
            repaired: 1,
            wraps: 1,
          },
        ]);
        yield* settledCount(0)(
          users.getByName(user),
          "SELECT retry_key_digest FROM canonical_request_receipts"
        );
      })
  );
  test.effect(
    "preserves an earlier repaired wake and inspects shared owners independently of unavailable continuations",
    () =>
      Effect.gen(function* () {
        const start = yield* nativeUserPlatform;
        const runtime = yield* start();
        const now = yield* Clock.currentTimeMillis;

        const directory = (yield* native(() =>
          runtime.getDurableObjectNamespace("DIRECTORY", "core")
        )).getByName("directory-v1");

        const pricing = (yield* native(() =>
          runtime.getDurableObjectNamespace("PRICING", "core")
        )).getByName("pricing");

        const erasure = (yield* native(() =>
          runtime.getDurableObjectNamespace("ERASURE", "core")
        )).getByName("erasure-registry-v1");

        const check = (
          owner: typeof directory
        ): Effect.Effect<Awaited<ReturnType<typeof owner.fetch>>> =>
          native(() => owner.fetch("https://owner.internal/work/check", { method: "POST" }));

        expect((yield* check(directory)).status).toBe(204);

        const local = yield* native(() =>
          runtime.unsafeGetDurableObjectStorage("core", "Directory", { name: "directory-v1" })
        );

        yield* native(() =>
          local.exec(
            "INSERT INTO unresolved_source_buckets(subject,virtual_at_ms) VALUES (?,?)",
            "f".repeat(64),
            now + 3600000
          )
        );
        expect((yield* check(directory)).headers.get("fidy-alarm-repaired")).toBe("1");
        expect((yield* check(directory)).headers.get("fidy-alarm-repaired")).toBe("0");
        expect((yield* check(pricing)).status).toBe(204);

        const registration = {
          operationId: "22530000-0000-4000-8000-000000000002",
          userId: user,
          billingPeriod: "weekly",
          admission: {
            kind: "renewal",
            previousPaidAttemptId: "22530000-0000-4000-8000-000000000003",
          },
          inputsDigest: "a".repeat(64),
          deadlineMs: now + 60000,
        };

        const response = yield* native(() =>
          pricing.fetch("https://pricing.invalid/register", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(registration),
          })
        );

        expect(response.status).toBe(200);
        expect(yield* native(() => response.json())).toMatchObject(registration);
        const scheduled = yield* check(pricing);
        expect(scheduled.status).toBe(204);
        expect(scheduled.headers.get("fidy-alarm-repaired")).toBe("0");
        expect((yield* check(erasure)).status).toBe(204);
      })
  );
});

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  test.effect(
    "warns at five minutes, escalates by ten and retains unknown schema coverage after a completed wrap",
    () =>
      Effect.gen(function* () {
        const logs = recording<string>();
        const runtime = yield* (yield* nativeBrowserPlatform)(undefined, logs);
        const executor = yield* maintenance(runtime);
        const now = yield* Clock.currentTimeMillis;
        yield* native(() =>
          executor.fetch("https://maintenance.invalid/watchdog", {
            method: "POST",
            headers: { "x-maintenance-scheduled-at": String(now) },
          })
        );

        const registry = yield* native(() =>
          runtime.unsafeGetDurableObjectStorage("core", "Maintenance", {
            name: "core-maintenance-v1",
          })
        );

        const maintenanceNamespace = yield* native(() =>
          runtime.getDurableObjectNamespace("MAINTENANCE", "core")
        );

        const id = coveredUser;
        yield* native(() =>
          registry.exec("INSERT INTO lifetime_registry(user_id,registered_ms) VALUES(?,1)", id)
        );

        yield* Effect.forEach(
          [
            [290000, "none"],
            [301000, "warning"],
            [590000, "warning"],
            [601000, "critical"],
          ] as const,
          coverageAt(registry, maintenanceNamespace, logs),
          { discard: true }
        );

        expect(
          logs.items
            .filter((line) => line.includes("fidy.operational"))
            .some((line) => line.includes(id))
        ).toBe(false);
      })
  );
  test.effect(
    "ages coverage from the earliest due User that is not retired",
    () => earliestDueCoverage
  );
  test.effect(
    "emits the monitored restricted-capacity critical signal and a native-only completed sweep",
    () =>
      Effect.gen(function* () {
        const logs = recording<string>();
        const runtime = yield* (yield* nativeBrowserPlatform)("1", logs);
        const ns = yield* native(() => runtime.getDurableObjectNamespace("MAINTENANCE", "core"));

        const registry = yield* native(() =>
          runtime.unsafeGetDurableObjectStorage("core", "Maintenance", {
            name: "core-maintenance-v1",
          })
        );

        yield* native(() => registry.exec("UPDATE lifetime_registry SET observed_ms=0"));
        const now = yield* Clock.currentTimeMillis;
        expect(
          (yield* native(() =>
            ns.getByName("core-maintenance-v1").fetch("https://maintenance.invalid/watchdog", {
              method: "POST",
              headers: {
                "x-maintenance-scheduled-at": String(now),
                "fidy-native-inspection": "1",
              },
            })
          )).status
        ).toBe(204);

        yield* native(() => logs.until(reportsRestrictedSweep));
      })
  );
});
