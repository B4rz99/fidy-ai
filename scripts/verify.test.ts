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
    try: async (signal) => {
      const child = Bun.spawn(
        [
          process.execPath,
          Bun.fileURLToPath(new URL("./verify.ts", import.meta.url)),
          "--group",
          group,
        ],
        { env: { ...Bun.env, ...env }, stdout: "pipe", stderr: "pipe", signal }
      );

      const [exitCode, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);

      return { exitCode, stdout, stderr };
    },
    catch: () => new FixtureUnavailable(),
  });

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
  "installs static prerequisites before overlapping independent checks and retains failures",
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
[[ "\${GOMAXPROCS:-}" == 4 ]] || exit 4
if [[ "$*" == *lint:rules* ]]; then
  [[ ! -f "$STATIC_RENDEZVOUS/suppressions" && ! -f "$STATIC_RENDEZVOUS/types" ]] || exit 5
  touch "$STATIC_RENDEZVOUS/rules-complete"
  [[ "\${FAIL_STATIC:-}" != rules ]] || exit 1
  exit 0
fi
[[ -f "$STATIC_RENDEZVOUS/rules-complete" ]] || exit 6
suite=other
if [[ "$*" == *lint:type-aware* ]]; then suite=compiler; fi
if [[ "$*" == *lint:suppressions* ]]; then suite=suppressions; fi
if [[ "$*" == *format:check* ]]; then suite=types; fi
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
        ["", "rules", "compiler", "suppressions", "types"] as const,
        Effect.fnUntraced(function* (failure) {
          Bun.spawnSync([
            "rm",
            "-f",
            `${directory}/installed`,
            `${directory}/rules-complete`,
            `${directory}/compiler`,
            `${directory}/suppressions`,
            `${directory}/types`,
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
            types: "Format",
            compiler: "oxlint type-aware",
            suppressions: "Lint suppressions",
          };

          expect(result.stderr).toContain(labels[failure]);
        }),
        { discard: true }
      );
    })
);
