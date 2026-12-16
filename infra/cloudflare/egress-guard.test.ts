import { it } from "@effect/vitest";
import { Effect, Predicate } from "effect";
import { FetchHttpClient } from "effect/http";
import { expect } from "vitest";
import { flushEgressReports, takeLocalRuntimeEscapes } from "~/test-support/egress-guard";

const unreachable = "egress-probe.invalid";

const messageOf = (error: unknown): string =>
  Predicate.isError(error) ? error.message : "a rejection without a message";

const settled = <Value>(attempt: () => Promise<Value>): Effect.Effect<Value, string> =>
  Effect.tryPromise({ try: attempt, catch: messageOf });

it.live("refuses an infrastructure test request bound for the internet before it leaves", () =>
  Effect.gen(function* () {
    const send = yield* FetchHttpClient.Fetch;

    const refusal = yield* Effect.flip(
      settled(() => send(`https://${unreachable}/infrastructure`))
    );

    expect(refusal).toContain("outside the local runtime");
    expect(takeLocalRuntimeEscapes()).toEqual([
      `The test process addressed https://${unreachable}`,
    ]);
  }).pipe(Effect.orDie)
);

it.live("runs wrangler and alchemy children behind a proxy that refuses internet requests", () =>
  Effect.gen(function* () {
    const child = Bun.spawn(
      [
        process.execPath,
        "-e",
        `fetch("https://${unreachable}/alchemy").then(() => console.log("reached"), () => console.log("refused"))`,
      ],
      { env: { PATH: Bun.env.PATH, ALCHEMY_STAGE: "egress-probe" }, stdout: "pipe" }
    );

    expect((yield* settled(() => new Response(child.stdout).text())).trim()).toBe("refused");
    expect(Bun.env.WRANGLER_SEND_METRICS).toBe("false");
    expect(Bun.env.ALCHEMY_TELEMETRY_DISABLED).toBe("1");
    yield* settled(flushEgressReports);
    expect(takeLocalRuntimeEscapes()).toEqual([`A child process addressed ${unreachable}:443`]);
  }).pipe(Effect.orDie)
);
