import assert from "node:assert/strict";
import { it } from "@effect/vitest";
import { Cause, Deferred, Effect, Exit, Fiber, Logger, Option, Schema } from "effect";
import { expect } from "vitest";
import { TelemetryWorkRecord } from "~/observability/declarations";
import { ScheduledWorkFailed } from "./maintenance-contract";
import { executeDueSchedule, executeSchedule } from "./maintenance";
import { makeWorkerTelemetry, observeWorkerExecution } from "~/runtime/telemetry/telemetry";

it.effect("keeps fast checks running while dispatch and cleanup wait for their due windows", () =>
  Effect.gen(function* () {
    const completed: Array<string> = [];

    const activities = [
      { operation: "async.health", work: Effect.sync(() => completed.push("health")) },
      {
        operation: "emailReplacement.dispatch",
        work: Effect.sync(() => completed.push("email")),
      },
      {
        operation: "billing.cancellation.dispatch",
        work: Effect.sync(() => completed.push("cancellation")),
      },
      {
        operation: "dashboard.projectionRepair",
        work: Effect.sync(() => completed.push("dashboard")),
      },
      { operation: "ingestion.mediaRetention", work: Effect.sync(() => completed.push("media")) },
      { operation: "audit.retention", work: Effect.sync(() => completed.push("audit")) },
    ] as const;

    yield* Effect.forEach(
      [
        [1, ["health"]],
        [5, ["health", "email"]],
        [15, ["health", "email", "cancellation", "dashboard"]],
        [60, ["health", "email", "cancellation", "dashboard", "media"]],
        [1_439, ["health"]],
        [1_440, ["health", "email", "cancellation", "dashboard", "media", "audit"]],
      ] as const,
      Effect.fnUntraced(function* ([minute, expected]) {
        completed.length = 0;
        yield* executeDueSchedule({ activities, nowEpochMs: minute * 60_000 + 5_000 });
        expect(completed).toEqual(expected);
      }),
      { discard: true }
    );
  })
);

it.effect("attempts independent retention after a failed activity before reporting failure", () =>
  Effect.gen(function* () {
    const completed: Array<string> = [];

    const result = yield* executeSchedule([
      { operation: "emailReplacement.dispatch", work: Effect.fail(undefined) },
      {
        operation: "audit.retention",
        work: Effect.sync(() => completed.push("audit")),
      },
      {
        operation: "ingestion.stagingSweep",
        work: Effect.sync(() => completed.push("staging")),
      },
    ]).pipe(Effect.exit);

    expect(completed).toEqual(["audit", "staging"]);
    assert.deepStrictEqual(result, Exit.fail(new ScheduledWorkFailed({ cause: Option.none() })));
  })
);

it.effect("contains typed failures and defects in bounded logs and one failed Work record", () =>
  Effect.gen(function* () {
    const privateDetail = "private-owner-material-sentinel";
    const logs: Array<unknown> = [];
    const logCauses: Array<Cause.Cause<unknown>> = [];
    const records: Array<TelemetryWorkRecord> = [];
    let retained = false;

    const logger = Logger.make<unknown, void>(({ message, cause }) => {
      logs.push(message);
      logCauses.push(cause);
    });

    const result = yield* executeSchedule([
      { operation: "emailReplacement.dispatch", work: Effect.fail(privateDetail) },
      { operation: "billing.refund.dispatch", work: Effect.die(new Error(privateDetail)) },
      {
        operation: "audit.retention",
        work: Effect.sync(() => {
          retained = true;
        }),
      },
    ]).pipe(
      observeWorkerExecution({
        environment: { RELEASE_GIT_SHA: "0123456789abcdef0123456789abcdef01234567" },
        telemetry: makeWorkerTelemetry((record) => records.push(record)),
        operation: "worker.core.scheduled",
      }),
      Effect.exit,
      Effect.provideService(Logger.CurrentLoggers, new Set([logger]))
    );

    expect(retained).toBe(true);
    assert.deepStrictEqual(result, Exit.fail(new ScheduledWorkFailed({ cause: Option.none() })));
    expect(logs).toEqual([
      [
        {
          component: "scheduled-work",
          operation: "emailReplacement.dispatch",
          outcome: "failed",
        },
      ],
      [
        {
          component: "scheduled-work",
          operation: "billing.refund.dispatch",
          outcome: "failed",
        },
      ],
    ]);
    expect(logCauses.every((cause) => cause.reasons.length === 0)).toBe(true);
    expect(records).toHaveLength(1);

    const record = yield* Schema.decodeUnknownEffect(TelemetryWorkRecord, {
      onExcessProperty: "error",
    })(records[0]);

    expect(record.traceId).toBeDefined();
    expect(record.spanId).toBeDefined();
    expect(records).toMatchObject([
      {
        release: "0123456789abcdef0123456789abcdef01234567",
        operation: "worker.core.scheduled",
        provider: "cloudflare-workers",
        outcome: "failed",
        attempt: 1,
        latencyMilliseconds: 0,
      },
    ]);

    const exported = yield* Schema.encodeEffect(
      Schema.Unknown.pipe(Schema.Array, Schema.fromJsonString)
    )([logs, records]);

    expect(exported).not.toContain(privateDetail);
  })
);

it.effect("cancels active work and runs its cleanup without starting the next activity", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    let released = false;
    let laterStarted = false;
    const records: Array<TelemetryWorkRecord> = [];

    const fiber = yield* executeSchedule([
      {
        operation: "emailReplacement.dispatch",
        work: Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Effect.never),
          Effect.ensuring(
            Effect.sync(() => {
              released = true;
            })
          )
        ),
      },
      {
        operation: "audit.retention",
        work: Effect.sync(() => {
          laterStarted = true;
        }),
      },
    ]).pipe(
      observeWorkerExecution({
        environment: { RELEASE_GIT_SHA: "0123456789abcdef0123456789abcdef01234567" },
        telemetry: makeWorkerTelemetry((record) => records.push(record)),
        operation: "worker.core.scheduled",
      }),
      Effect.forkChild
    );

    yield* Deferred.await(started);
    yield* Fiber.interrupt(fiber);
    const result = yield* Fiber.await(fiber);
    expect(Exit.isFailure(result) && Cause.hasInterrupts(result.cause)).toBe(true);
    expect(released).toBe(true);
    expect(laterStarted).toBe(false);
    expect(records.map(({ outcome }) => outcome)).toEqual(["interrupted"]);
  })
);

it.effect("does not carry a prior invocation's failure into a successful schedule", () =>
  Effect.gen(function* () {
    let attempts = 0;

    const schedule = executeSchedule([
      {
        operation: "audit.retention",
        work: Effect.suspend(() => {
          attempts += 1;

          return attempts === 1 ? Effect.fail(undefined) : Effect.void;
        }),
      },
    ]);

    assert.deepStrictEqual(
      yield* Effect.exit(schedule),
      Exit.fail(new ScheduledWorkFailed({ cause: Option.none() }))
    );
    assert.deepStrictEqual(yield* Effect.exit(schedule), Exit.void);
    expect(attempts).toBe(2);
  })
);

it.effect("preserves an activity interruption and does not start later work", () =>
  Effect.gen(function* () {
    let released = false;
    let laterStarted = false;

    const result = yield* executeSchedule([
      {
        operation: "emailReplacement.dispatch",
        work: Effect.interrupt.pipe(
          Effect.ensuring(
            Effect.sync(() => {
              released = true;
            })
          )
        ),
      },
      {
        operation: "audit.retention",
        work: Effect.sync(() => {
          laterStarted = true;
        }),
      },
    ]).pipe(Effect.exit);

    expect(Exit.isFailure(result) && Cause.hasInterrupts(result.cause)).toBe(true);
    expect(released).toBe(true);
    expect(laterStarted).toBe(false);
  })
);
