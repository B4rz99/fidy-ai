import { it } from "@effect/vitest";
import { Effect, Predicate } from "effect";
import { FetchHttpClient } from "effect/http";
import { expect } from "vitest";
import { flushEgressReports, takeLocalRuntimeEscapes } from "~/test-support/egress-guard";

const unreachable = "egress-probe.invalid";

const messageOf = (error: unknown): string =>
  Predicate.isError(error) ? error.message : "a rejection without a message";

it.live("refuses an infrastructure test request bound for the internet before it leaves", () =>
  Effect.gen(function* () {
    const send = yield* FetchHttpClient.Fetch;

    const refusal = yield* Effect.tryPromise({
      try: () => send(`https://${unreachable}/infrastructure`),
      catch: messageOf,
    }).pipe(Effect.flip, Effect.orDie);

    expect(refusal).toContain("outside the local runtime");
    expect(takeLocalRuntimeEscapes()).toEqual([
      `The test process addressed https://${unreachable}`,
    ]);
  })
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

    const output = yield* Effect.tryPromise({
      try: () => new Response(child.stdout).text(),
      catch: messageOf,
    }).pipe(Effect.orDie);

    expect(output.trim()).toBe("refused");
    expect(Bun.env.WRANGLER_SEND_METRICS).toBe("false");
    expect(Bun.env.ALCHEMY_TELEMETRY_DISABLED).toBe("1");
    yield* Effect.tryPromise({ try: flushEgressReports, catch: messageOf }).pipe(Effect.orDie);
    expect(takeLocalRuntimeEscapes()).toEqual([`A child process addressed ${unreachable}:443`]);
  })
);
