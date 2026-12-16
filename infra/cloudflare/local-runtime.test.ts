import { it } from "@effect/vitest";
import { Effect, Predicate } from "effect";
import { FetchHttpClient } from "effect/http";
import { expect } from "vitest";
import { takeLocalRuntimeEscapes } from "~/test-support/local-runtime";

const unreachable = "https://egress-probe.invalid";

it.live("refuses an infrastructure test request bound for the internet before it leaves", () =>
  Effect.gen(function* () {
    const send = yield* FetchHttpClient.Fetch;

    const refusal = yield* Effect.tryPromise({
      try: () => send(`${unreachable}/infrastructure`),
      catch: (error) =>
        Predicate.isError(error) ? error.message : "a rejection without a message",
    }).pipe(Effect.flip, Effect.orDie);

    expect(refusal).toContain("outside the local runtime");
    expect(takeLocalRuntimeEscapes()).toEqual([`The test process addressed ${unreachable}`]);
  })
);
