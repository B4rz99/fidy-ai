import { it } from "@effect/vitest";
import { Effect, Predicate } from "effect";
import { FetchHttpClient } from "effect/http";
import { expect } from "vitest";
import { flushEgressReports, takeLocalRuntimeEscapes } from "~/test-support/egress-guard";

const unreachable = "egress-probe.invalid";

const childProbe = `fetch("https://${unreachable}/child").then(() => console.log("reached"), () => console.log("refused"))`;

const messageOf = (error: unknown): string =>
  Predicate.isError(error) ? error.message : "a rejection without a message";

const settled = <Value>(attempt: () => Promise<Value>): Effect.Effect<Value> =>
  Effect.tryPromise({ try: attempt, catch: messageOf }).pipe(Effect.orDie);

it.live("refuses a unit test request bound for the internet before it leaves", () =>
  Effect.gen(function* () {
    const send = yield* FetchHttpClient.Fetch;

    const refusal = yield* Effect.tryPromise({
      try: () => send(`https://${unreachable}/unit`),
      catch: messageOf,
    }).pipe(Effect.flip, Effect.orDie);

    expect(refusal).toContain("outside the local runtime");
    expect(takeLocalRuntimeEscapes()).toEqual([
      `The test process addressed https://${unreachable}`,
    ]);
  })
);

it.live("refuses a WebSocket from the test process to the internet", () =>
  Effect.sync(() => {
    expect(() => new WebSocket(`wss://${unreachable}/socket`)).toThrow("outside the local runtime");
    expect(takeLocalRuntimeEscapes()).toEqual([
      `A WebSocket from the test process addressed wss://${unreachable}`,
    ]);
  })
);

it.live(
  "runs child processes behind a proxy that refuses and reports their internet requests",
  () =>
    Effect.gen(function* () {
      const inherited = Bun.spawn([process.execPath, "-e", childProbe], { stdout: "pipe" });

      expect((yield* settled(() => new Response(inherited.stdout).text())).trim()).toBe("refused");

      const explicit = process
        .getBuiltinModule("node:child_process")
        .spawnSync(process.execPath, ["-e", childProbe], {
          env: { PATH: Bun.env.PATH },
          encoding: "utf8",
        });

      expect(explicit.stdout.trim()).toBe("refused");
      yield* settled(flushEgressReports);
      expect(takeLocalRuntimeEscapes()).toEqual([
        `A child process addressed ${unreachable}:443`,
        `A child process addressed ${unreachable}:443`,
      ]);
    })
);
