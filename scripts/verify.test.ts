import { afterEach, expect } from "vitest";
import { it } from "@effect/vitest";
import { Data, Effect } from "effect";

class FixtureUnavailable extends Data.TaggedError("FixtureUnavailable") {}

const fixtures: Array<string> = [];

type VerifyResult = Readonly<{ exitCode: number; stdout: string; stderr: string }>;

const runVerify = (
  group: "unit" | "static",
  env: Readonly<Record<string, string>>
): Effect.Effect<VerifyResult, FixtureUnavailable> =>
  Effect.tryPromise({
    try: (signal) => {
      const child = Bun.spawn(
        [
          process.execPath,
          Bun.fileURLToPath(new URL("./verify.ts", import.meta.url)),
          "--group",
          group,
        ],
        { env: { ...Bun.env, ...env }, stdout: "pipe", stderr: "pipe", signal }
      );

      return Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
    },
    catch: () => new FixtureUnavailable(),
  }).pipe(Effect.map(([exitCode, stdout, stderr]) => ({ exitCode, stdout, stderr })));

afterEach(() => {
  for (const fixture of fixtures.splice(0)) Bun.spawnSync(["rm", "-rf", fixture]);
});

it.effect("overlaps unit suites within four workers and propagates either suite's failure", () =>
  Effect.gen(function* () {
    const temporary = Bun.spawnSync(["mktemp", "-d"]);
    expect(temporary.exitCode).toBe(0);
    const directory = new TextDecoder().decode(temporary.stdout).trim();
    fixtures.push(directory);
    yield* Effect.tryPromise({
      try: () =>
        Bun.write(
          `${directory}/bun`,
          `#!/usr/bin/env bash
set -eu
[[ "$*" == *"--maxWorkers=2"* ]] || exit 3
suite=other
if [[ "$*" == *"apps/cli"* ]]; then suite=cli; fi
if [[ "$*" == *"apps/server test:coverage"* ]]; then suite=coverage; fi
printf 'CHECK %s\\n' "$*"
if [[ "$suite" == other ]]; then exit 0; fi
if [[ "$suite" == cli ]]; then : > "\${UNIT_RENDEZVOUS}/overlap"; else : < "\${UNIT_RENDEZVOUS}/overlap"; fi
[[ "\${FAIL_SUITE:-}" != "$suite" ]] || exit 1
`
        ),
      catch: () => new FixtureUnavailable(),
    });
    expect(Bun.spawnSync(["chmod", "+x", `${directory}/bun`]).exitCode).toBe(0);
    expect(Bun.spawnSync(["mkfifo", `${directory}/overlap`]).exitCode).toBe(0);

    yield* Effect.forEach(
      [
        [
          "",
          (result: VerifyResult): void => expect(result.stdout.match(/^CHECK /gmu)).toHaveLength(6),
        ],
        [
          "cli",
          (result: VerifyResult): void => expect(result.stderr).toContain("CLI behavior tests"),
        ],
        [
          "coverage",
          (result: VerifyResult): void => expect(result.stderr).toContain("Server coverage tests"),
        ],
      ] as const,
      Effect.fnUntraced(function* ([failure, verifyOutput]) {
        const result = yield* runVerify("unit", {
          UNIT_RENDEZVOUS: directory,
          FAIL_SUITE: failure,
          PATH: `${directory}:${Bun.env.PATH}`,
        });

        expect(result.exitCode).toBe(failure === "" ? 0 : 1);
        verifyOutput(result);
      }),
      { discard: true }
    );
  })
);

it.effect(
  "runs static prerequisites and the largest check alone before overlapping the rest, retaining failures",
  () =>
    Effect.gen(function* () {
      const temporary = Bun.spawnSync(["mktemp", "-d"]);
      expect(temporary.exitCode).toBe(0);
      const directory = new TextDecoder().decode(temporary.stdout).trim();
      fixtures.push(directory);
      yield* Effect.tryPromise({
        try: () =>
          Bun.write(
            `${directory}/bun`,
            `#!/usr/bin/env bash
set -eu
if [[ "$*" == 'install --frozen-lockfile' ]]; then
  touch "$STATIC_RENDEZVOUS/installed"
  exit 0
fi
[[ -f "$STATIC_RENDEZVOUS/installed" ]] || exit 2
processors=4
if [[ "$*" == *lint:type-aware* ]]; then processors=1; fi
[[ "\${GOMAXPROCS:-}" == "$processors" ]] || exit 4
if [[ "$*" == *lint:rules* ]]; then
  [[ ! -f "$STATIC_RENDEZVOUS/suppressions" && ! -f "$STATIC_RENDEZVOUS/format" ]] || exit 5
  touch "$STATIC_RENDEZVOUS/rules-complete"
  [[ "\${FAIL_STATIC:-}" != rules ]] || exit 1
  exit 0
fi
[[ -f "$STATIC_RENDEZVOUS/rules-complete" ]] || exit 6
suite=other
if [[ "$*" == *lint:type-aware* ]]; then
  [[ ! -f "$STATIC_RENDEZVOUS/suppressions" && ! -f "$STATIC_RENDEZVOUS/compiler" ]] || exit 7
  touch "$STATIC_RENDEZVOUS/lint-complete"
  [[ "\${FAIL_STATIC:-}" != lint ]] || exit 1
  exit 0
fi
[[ -f "$STATIC_RENDEZVOUS/lint-complete" ]] || exit 8
if [[ "$*" == "run typecheck" ]]; then suite=compiler; fi
if [[ "$*" == *lint:suppressions* ]]; then suite=suppressions; fi
if [[ "$*" == *format:check* ]]; then suite=format; fi
if [[ "$suite" == other ]]; then exit 0; fi
touch "$STATIC_RENDEZVOUS/$suite"
if [[ "$suite" == compiler ]]; then : > "$STATIC_RENDEZVOUS/overlap"; fi
if [[ "$suite" == suppressions ]]; then : < "$STATIC_RENDEZVOUS/overlap"; fi
[[ "\${FAIL_STATIC:-}" != "$suite" ]] || exit 1
`
          ),
        catch: () => new FixtureUnavailable(),
      });
      expect(Bun.spawnSync(["chmod", "+x", `${directory}/bun`]).exitCode).toBe(0);
      expect(Bun.spawnSync(["mkfifo", `${directory}/overlap`]).exitCode).toBe(0);

      yield* Effect.forEach(
        ["", "rules", "lint", "compiler", "suppressions", "format"] as const,
        Effect.fnUntraced(function* (failure) {
          Bun.spawnSync([
            "rm",
            "-f",
            `${directory}/installed`,
            `${directory}/rules-complete`,
            `${directory}/lint-complete`,
            `${directory}/compiler`,
            `${directory}/suppressions`,
            `${directory}/format`,
          ]);

          const result = yield* runVerify("static", {
            STATIC_RENDEZVOUS: directory,
            FAIL_STATIC: failure,
            PATH: `${directory}:${Bun.env.PATH}`,
          });

          expect(result.exitCode).toBe(failure === "" ? 0 : 1);

          const labels = {
            "": "",
            rules: "Lint rule regressions",
            lint: "oxlint type-aware",
            format: "Format",
            compiler: "Project-reference build",
            suppressions: "Lint suppressions",
          };

          expect(result.stderr).toContain(labels[failure]);
        }),
        { discard: true }
      );
    })
);
