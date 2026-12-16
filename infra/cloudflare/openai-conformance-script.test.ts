import { describe, it } from "vitest";
import { BunServices } from "@effect/platform-bun";
import { beforeEach, expect } from "@effect/vitest";
import { Config, Data, Effect, FileSystem, Layer, Match, Option, Schema, Stream } from "effect";

import { ChildProcess } from "effect/process";

class FixtureFailure extends Data.TaggedError("FixtureFailure")<{ cause: unknown }> {}

const wait = <A>(run: () => Promise<A>): Effect.Effect<A, FixtureFailure> =>
  Effect.tryPromise({ try: run, catch: (cause) => new FixtureFailure({ cause }) });

const conforming = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown))({
  modelApprovalRevision: "openai-gpt-6-luna-v1",
  outcome: "conforming",
});

const workerReady = (path: string): Promise<void> =>
  Effect.runPromise(
    Effect.gen(function* () {
      while (!(yield* wait(() => Bun.file(path).exists()))) yield* Effect.sleep("10 millis");
    }).pipe(Effect.timeout("5 seconds"))
  );

type Scenario = "readiness-headers" | "post-headers" | "post-body" | "healthy" | "refused";

const strictReport = {
  category: "InvalidOutput",
  allowQuotaDeferral: false,
  deferred: false,
  revision: "openai-gpt-6-luna-v1",
  prerequisiteFailure: false,
  trailingJson: "",
};

type Report = typeof strictReport;

type ScriptResult = {
  report: Report;
  result: number;
  output: string;
  diagnostic: string;
  gets: number;
  posts: number;
  tmp: ReadonlyArray<string>;
  settled: boolean;
  settledReady: boolean;
};

const failureDiagnostic = (check: string, report: Report): string => {
  if (report.revision !== strictReport.revision || report.trailingJson !== "") {
    return "OpenAI conformance failed: check=internal category=UnexpectedFailure\n";
  }

  return `OpenAI conformance failed: check=${check} category=${report.category}\n`;
};

const assertDiagnostic = (scenario: Scenario, result: ScriptResult, check?: string): void => {
  const { report, diagnostic, output } = result;

  Match.value(scenario).pipe(
    Match.when("readiness-headers", () =>
      expect(diagnostic).toContain("readiness request timed out")
    ),
    Match.whenOr("post-headers", "post-body", () =>
      expect(diagnostic).toBe("OpenAI conformance request failed.\n")
    ),
    Match.orElse(() => undefined)
  );

  Option.match(Option.fromUndefinedOr(check), {
    onNone: () => undefined,
    onSome: (failed) => {
      expect(diagnostic).toBe(
        report.deferred
          ? `::warning::OpenAI live conformance deferred: check=${failed} category=ProviderQuotaExceeded. Model behavior remains unverified; deterministic checks passed.\n`
          : failureDiagnostic(failed, report)
      );
      expect(output + diagnostic).not.toContain("fixture-private-content");
    },
  });
};

const assertPrerequisiteFailure = (result: ScriptResult): void => {
  expect(result.result).toBe(23);
  expect(result.gets).toBe(0);
  expect(result.posts).toBe(0);
  expect(result.output + result.diagnostic).toBe("");
  expect(result.settledReady).toBe(false);
};

const assertOutcome = (scenario: Scenario, result: ScriptResult, check?: string): void => {
  const { report } = result;
  expect(result.tmp).toEqual([]);

  if (report.prerequisiteFailure) return assertPrerequisiteFailure(result);

  const passed = scenario === "healthy" && check === undefined;
  expect(result.result).toBe(passed || report.deferred ? 0 : 1);
  expect(result.gets).toBe(1);
  expect(result.posts).toBe(scenario === "readiness-headers" ? 0 : 1);
  expect(result.output.includes("OpenAI model conformance passed.")).toBe(passed);
  assertDiagnostic(scenario, result, check);
  expect(result.settled).toBe(true);
};

const runExercise = Effect.fn(function* (
  scenario: Scenario,
  check?: string,
  report: Report = strictReport
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Config.String("PATH");

  const directory = yield* Effect.acquireRelease(
    fs.makeTempDirectory({ prefix: "fidy-curl-" }),
    (directory) => fs.remove(directory, { recursive: true, force: true }).pipe(Effect.orDie)
  );

  yield* fs.makeDirectory(`${directory}/bin`);
  yield* fs.makeDirectory(`${directory}/tmp`);

  const source = yield* fs.readFileString(
    new URL("./scripts/check-openai-conformance.sh", import.meta.url).pathname
  );

  yield* fs.makeDirectory(`${directory}/infra/cloudflare/scripts`, { recursive: true });
  yield* fs.makeDirectory(`${directory}/scripts/cli-release`, { recursive: true });
  yield* fs.copyFile(
    new URL("../../scripts/cli-release/command.py", import.meta.url).pathname,
    `${directory}/scripts/cli-release/command.py`
  );
  yield* fs.writeFileString(`${directory}/infra/cloudflare/scripts/check.sh`, source);
  yield* fs.writeFileString(
    `${directory}/bin/bun`,
    `#!/bin/sh\nexit ${report.prerequisiteFailure ? 23 : 0}\n`
  );
  yield* fs.writeFileString(
    `${directory}/bin/wrangler`,
    `#!/bin/sh\nexec '${process.execPath}' '${directory}/worker.js'\n`
  );

  const marker = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.String))(
    `${directory}/worker.settled`
  );

  yield* fs.writeFileString(
    `${directory}/worker.js`,
    `
      process.on("SIGTERM", async () => {
        await Bun.write(${marker}, "settled");
        process.exit(0);
      });
      await Bun.write(${marker} + ".ready", "ready");
      setInterval(() => {}, 1000);
    `
  );
  yield* fs.chmod(`${directory}/bin/bun`, 0o700);
  yield* fs.chmod(`${directory}/bin/wrangler`, 0o700);
  let gets = 0;
  let posts = 0;
  const held = Promise.withResolvers<Response>();

  const body = new ReadableStream<Uint8Array>({
    start: (controller): void => controller.enqueue(new TextEncoder().encode(conforming)),
  });

  const server = yield* Effect.acquireRelease(
    Effect.sync(() =>
      Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        idleTimeout: 0,
        fetch: (request): Response | Promise<Response> => {
          if (request.method === "GET") {
            gets += 1;

            return workerReady(`${directory}/worker.settled.ready`).then(() =>
              scenario === "readiness-headers" ? held.promise : new Response(null, { status: 404 })
            );
          }

          posts += 1;

          if (scenario === "post-headers") {
            return held.promise;
          }

          if (scenario === "post-body") {
            return new Response(body, {
              headers: {
                "content-length": String(new TextEncoder().encode(conforming).byteLength + 1),
              },
            });
          }

          return new Response(
            check === undefined
              ? conforming
              : JSON.stringify({
                  modelApprovalRevision: report.revision,
                  outcome: "non_conforming",
                  check,
                  category: report.category,
                  privateContent: "fixture-private-content",
                }) + report.trailingJson,
            { status: scenario === "refused" ? 503 : 200 }
          );
        },
      })
    ),
    (server) =>
      Effect.gen(function* () {
        held.resolve(new Response(null, { status: 503 }));
        yield* wait(() => server.stop(true));
      }).pipe(Effect.orDie)
  );

  const owned = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const child = Bun.spawn(
        ["bash", `${directory}/infra/cloudflare/scripts/check.sh`].concat(
          report.allowQuotaDeferral ? ["--allow-quota-deferral"] : []
        ),
        {
          cwd: directory,
          env: {
            PATH: `${directory}/bin:${path}`,
            TMPDIR: `${directory}/tmp`,
            HOSTED_AI_MODEL: "fixture-model",
            OPENAI_API_KEY: "synthetic-fixture-key",
            OPENAI_CONFORMANCE_TIMEOUT_SECONDS: "1",
            OPENAI_CONFORMANCE_PORT: String(server.port),
          },
          stdout: "pipe",
          stderr: "pipe",
        }
      );

      return {
        child,
        stdout: new Response(child.stdout).text(),
        stderr: new Response(child.stderr).text(),
      };
    }),
    ({ child, stdout, stderr }) =>
      Effect.gen(function* () {
        child.kill();
        held.resolve(new Response(null, { status: 503 }));
        yield* wait(() => server.stop(true));
        yield* wait(() => child.exited);
        yield* wait(() => Promise.all([stdout, stderr]));
      }).pipe(Effect.orDie)
  );

  const { child, stdout, stderr } = owned;

  const result = yield* wait(() => child.exited).pipe(Effect.timeout("20 seconds"));
  const output = yield* wait(() => stdout);
  const diagnostic = yield* wait(() => stderr);
  const tmp = yield* fs.readDirectory(`${directory}/tmp`);
  const settled = yield* fs.exists(`${directory}/worker.settled`);
  const settledReady = yield* fs.exists(`${directory}/worker.settled.ready`);

  return { report, result, output, diagnostic, gets, posts, tmp, settled, settledReady };
}, Effect.scoped);

const fixtureHookTimeoutMilliseconds = 30_000;

type ExerciseCase = Readonly<{
  suiteName: string;
  testName: string;
  scenario: Scenario;
  check: Option.Option<string>;
  report: Report;
}>;

const exerciseCase = ({ suiteName, testName, scenario, check, report }: ExerciseCase): void => {
  describe(suiteName, () => {
    let result = Option.none<ScriptResult>();

    beforeEach(
      () =>
        Effect.gen(function* () {
          const context = yield* Layer.build(BunServices.layer);

          result = Option.none();
          result = Option.some(
            yield* runExercise(scenario, Option.getOrUndefined(check), report).pipe(
              Effect.provideContext(context)
            )
          );
        }),
      fixtureHookTimeoutMilliseconds
    );

    it(testName, () => {
      assertOutcome(scenario, Option.getOrThrow(result), Option.getOrUndefined(check));
    });
  });
};

const invalidDeadlines = ["0", "181", "9999", "1.5", "-1", "invalid"] as const;

type DeadlineResult = Readonly<{
  timeout: (typeof invalidDeadlines)[number];
  status: number;
  stdout: string;
  stderr: string;
}>;

const measureDeadline = Effect.fn(function* (timeout: (typeof invalidDeadlines)[number]) {
  const child = yield* ChildProcess.make(
    "bash",
    [new URL("./scripts/check-openai-conformance.sh", import.meta.url).pathname],
    {
      env: {
        ...Bun.env,
        HOSTED_AI_MODEL: "fixture-model",
        OPENAI_API_KEY: "synthetic-fixture-key",
        OPENAI_CONFORMANCE_TIMEOUT_SECONDS: timeout,
      },
      forceKillAfter: "1 second",
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    }
  );

  return yield* Effect.all(
    {
      status: child.exitCode,
      stdout: child.stdout.pipe(Stream.decodeText, Stream.mkString),
      stderr: child.stderr.pipe(Stream.decodeText, Stream.mkString),
    },
    { concurrency: "unbounded" }
  ).pipe(Effect.map((result) => ({ timeout, ...result })));
});

const measureDeadlines = Effect.forEach(invalidDeadlines, measureDeadline, {
  concurrency: "unbounded",
}).pipe(Effect.scoped);

describe.concurrent("native conformance lifecycle", () => {
  for (const scenario of [
    "readiness-headers",
    "post-headers",
    "post-body",
    "healthy",
    "refused",
  ] as const) {
    exerciseCase({
      suiteName: `the ${scenario} scenario`,
      testName: "settles the native conformance script and owned resources",
      scenario,
      check: Option.none(),
      report: strictReport,
    });
  }

  for (const check of [
    "canonical_correction",
    "canonical_deletion",
    "canonical_date_only",
    "canonical_recurring_lifecycle",
    "canonical_recurring_read",
    "conversational_es_co",
  ]) {
    exerciseCase({
      suiteName: `the closed ${check} failure`,
      testName: "reports the closed failure without private content",
      scenario: "refused",
      check: Option.some(check),
      report: strictReport,
    });
  }

  exerciseCase({
    suiteName: "standalone live verification",
    testName: "keeps standalone live verification strict when provider quota is exhausted",
    scenario: "refused",
    check: Option.some("canonical_query"),
    report: { ...strictReport, category: "ProviderQuotaExceeded" },
  });

  for (const check of ["canonical_query", "structured_es_co"]) {
    exerciseCase({
      suiteName: `explicit deferral for ${check}`,
      testName: "allows a release to defer quota-exhausted verification explicitly",
      scenario: "refused",
      check: Option.some(check),
      report: {
        ...strictReport,
        category: "ProviderQuotaExceeded",
        allowQuotaDeferral: true,
        deferred: true,
      },
    });
  }

  for (const check of ["configuration", "internal"]) {
    exerciseCase({
      suiteName: `refusing quota reports from ${check}`,
      testName: "refuses a quota report from a check outside the deferral set",
      scenario: "refused",
      check: Option.some(check),
      report: {
        ...strictReport,
        category: "ProviderQuotaExceeded",
        allowQuotaDeferral: true,
      },
    });
  }

  exerciseCase({
    suiteName: "unexpected approval revision",
    testName: "refuses quota reports with an unexpected approval revision",
    scenario: "refused",
    check: Option.some("canonical_query"),
    report: {
      ...strictReport,
      category: "ProviderQuotaExceeded",
      allowQuotaDeferral: true,
      revision: "unapproved",
    },
  });

  exerciseCase({
    suiteName: "inconsistent HTTP status",
    testName: "refuses quota reports with an inconsistent HTTP status",
    scenario: "healthy",
    check: Option.some("canonical_query"),
    report: {
      ...strictReport,
      category: "ProviderQuotaExceeded",
      allowQuotaDeferral: true,
    },
  });

  for (const trailingJson of ["{}", "not-json"]) {
    exerciseCase({
      suiteName: `quota report followed by ${trailingJson}`,
      testName: "refuses a quota report followed by trailing JSON",
      scenario: "refused",
      check: Option.some("canonical_query"),
      report: {
        ...strictReport,
        category: "ProviderQuotaExceeded",
        allowQuotaDeferral: true,
        trailingJson,
      },
    });
  }

  exerciseCase({
    suiteName: "failed deterministic prerequisite",
    testName: "does not defer a failed deterministic prerequisite or start live inference",
    scenario: "refused",
    check: Option.some("canonical_query"),
    report: {
      ...strictReport,
      category: "ProviderQuotaExceeded",
      allowQuotaDeferral: true,
      prerequisiteFailure: true,
    },
  });

  exerciseCase({
    suiteName: "non-quota provider failure",
    testName: "keeps non-quota provider failures blocking releases",
    scenario: "refused",
    check: Option.some("canonical_query"),
    report: {
      ...strictReport,
      category: "ProviderUnavailable",
      allowQuotaDeferral: true,
    },
  });

  describe("client deadline validation", () => {
    let results = Option.none<ReadonlyArray<DeadlineResult>>();

    beforeEach(
      () =>
        Effect.gen(function* () {
          const context = yield* Layer.build(BunServices.layer);

          results = Option.none();
          results = Option.some(yield* measureDeadlines.pipe(Effect.provideContext(context)));
        }),
      fixtureHookTimeoutMilliseconds
    );

    it("refuses invalid or raised client deadlines before starting conformance work", () => {
      const observed = Option.getOrThrow(results);

      for (const { timeout, status, stdout, stderr } of observed) {
        expect(status, timeout).toBe(1);
        expect(stderr, timeout).toBe(
          "OpenAI conformance timeout must be an integer from 1 to 180 seconds.\n"
        );
        expect(stdout, timeout).toBe("");
      }
    });
  });
});
