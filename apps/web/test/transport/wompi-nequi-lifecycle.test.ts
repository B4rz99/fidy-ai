import { deepStrictEqual } from "node:assert";
import { it as effectIt } from "@effect/vitest";
import { Cause, Clock, Effect, Exit, Fiber, Option, Redacted } from "effect";
import { TestClock, TestConsole } from "effect/testing";
import { expect, it, vi } from "vitest";
import { NequiAuthorizationFailed, withApprovedNequiWithWompi } from "@/transport/wompi-nequi";

const tokenResponse = (
  status: "PENDING" | "APPROVED" | "DECLINED" | "ERROR",
  id = "nequi_test_example"
): Response => Response.json({ data: { id, status } });

it.each([
  { publicKey: "invalid", phoneNumber: "3991111111" },
  { publicKey: "pub_test_example", phoneNumber: "123" },
])("rejects invalid authorization input before provider egress: $publicKey/$phoneNumber", (input) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const provider = vi.fn(() => Promise.resolve(tokenResponse("APPROVED")));
      const phoneNumber = Redacted.make(input.phoneNumber);
      const clearPhone = vi.fn();

      const result = yield* Effect.exit(
        withApprovedNequiWithWompi(
          {
            ...input,
            phoneNumber,
            fetchImplementation: provider,
            clearPhone,
            onAwaiting: () => undefined,
          },
          (token) => token.pipe(Redacted.value, Effect.succeed)
        )
      );

      expect(Exit.isFailure(result)).toBe(true);
      expect(provider).not.toHaveBeenCalled();
      expect(clearPhone).toHaveBeenCalledTimes(1);
      expect(() => Redacted.value(phoneNumber)).toThrow();
    })
  )
);

it.each([
  { name: "declined", response: (): Response => tokenResponse("DECLINED") },
  { name: "provider error", response: (): Response => tokenResponse("ERROR") },
  { name: "invalid JSON", response: (): Response => new Response("CANARY-provider-body") },
  {
    name: "HTTP rejection with a body",
    response: (): Response => new Response("CANARY-provider-body", { status: 403 }),
  },
  {
    name: "HTTP rejection without a body",
    response: (): Response => new Response(null, { status: 403 }),
  },
  {
    name: "failed body cancellation",
    response: (): Response =>
      new Response(
        new ReadableStream({
          cancel: (): Promise<void> => Promise.reject(new Error("CANARY-cancel")),
        }),
        { status: 403 }
      ),
  },
])("fails closed without reflecting $name", ({ name, response }) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const phoneNumber = Redacted.make("3991111111");
      const awaiting = vi.fn();

      const result = yield* Effect.exit(
        withApprovedNequiWithWompi(
          {
            publicKey: "pub_test_example",
            phoneNumber,
            fetchImplementation: () => Promise.resolve(response()),
            clearPhone: () => undefined,
            onAwaiting: awaiting,
          },
          (token) => token.pipe(Redacted.value, Effect.succeed)
        )
      );

      deepStrictEqual(
        result,
        Exit.fail(
          new NequiAuthorizationFailed({
            reason: name === "declined" ? "declined" : "unavailable",
          })
        )
      );
      expect(awaiting).not.toHaveBeenCalled();
      expect(String(result)).not.toContain("CANARY");
      expect(() => Redacted.value(phoneNumber)).toThrow();
    })
  )
);

it("binds Production authorization to its fixed origin and token environment", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const provider = vi.fn((url: RequestInfo | URL) => {
        expect(url).toBe("https://production.wompi.co/v1/tokens/nequi");

        return Promise.resolve(tokenResponse("APPROVED", "nequi_prod_example"));
      });

      const token = yield* withApprovedNequiWithWompi(
        {
          publicKey: "pub_prod_example",
          phoneNumber: Redacted.make("3991111111"),
          fetchImplementation: provider,
          clearPhone: () => undefined,
          onAwaiting: () => undefined,
        },
        (token) => token.pipe(Redacted.value, Effect.succeed)
      );

      expect(token).toBe("nequi_prod_example");
      expect(provider.mock.calls).toHaveLength(1);
    })
  ));

(
  [
    { status: "APPROVED", id: "nequi_test_example", approved: true },
    { status: "DECLINED", id: "nequi_test_example", approved: false },
    { status: "ERROR", id: "nequi_test_example", approved: false },
    { status: "APPROVED", id: "nequi_test_changed", approved: false },
  ] as const
).forEach((outcome) => {
  effectIt.effect(
    `polls the original authorization and handles ${outcome.status}/${outcome.id}`,
    () =>
      Effect.gen(function* () {
        const awaiting = Promise.withResolvers<void>();

        const provider = vi
          .fn()
          .mockResolvedValueOnce(tokenResponse("PENDING"))
          .mockResolvedValueOnce(tokenResponse(outcome.status, outcome.id));

        const fiber = yield* Effect.forkChild(
          withApprovedNequiWithWompi(
            {
              publicKey: "pub_test_example",
              phoneNumber: Redacted.make("3991111111"),
              fetchImplementation: provider,
              clearPhone: () => undefined,
              onAwaiting: () => awaiting.resolve(),
            },
            (token) => token.pipe(Redacted.value, Effect.succeed)
          ),
          { startImmediately: true }
        );

        yield* Effect.tryPromise(() => awaiting.promise);
        yield* TestClock.adjust("3 seconds");
        const result = yield* Fiber.await(fiber);
        expect(Exit.isSuccess(result)).toBe(outcome.approved);
        expect(provider).toHaveBeenCalledTimes(2);
        expect(provider.mock.calls[1]?.[0]).toBe(
          "https://sandbox.wompi.co/v1/tokens/nequi/nequi_test_example"
        );
        expect(provider.mock.calls[1]?.[1]).toMatchObject({
          method: "GET",
          cache: "no-store",
          credentials: "omit",
          redirect: "manual",
        });
      })
  );
});

effectIt.effect("expires a pending authorization when its lifetime ends", () =>
  Effect.gen(function* () {
    const awaiting = Promise.withResolvers<void>();
    const provider = vi.fn(() => Promise.resolve(tokenResponse("PENDING")));

    const fiber = yield* Effect.forkChild(
      withApprovedNequiWithWompi(
        {
          publicKey: "pub_test_example",
          phoneNumber: Redacted.make("3991111111"),
          fetchImplementation: provider,
          clearPhone: () => undefined,
          onAwaiting: () => awaiting.resolve(),
        },
        (token) => token.pipe(Redacted.value, Effect.succeed)
      ),
      { startImmediately: true }
    );

    yield* Effect.tryPromise(() => awaiting.promise);
    yield* TestClock.adjust("5 minutes");
    deepStrictEqual(
      yield* Fiber.await(fiber),
      Exit.fail(new NequiAuthorizationFailed({ reason: "expired" }))
    );
    expect(provider).toHaveBeenCalledTimes(100);
  })
);

const cutOffResponse = (): Response =>
  new Response(
    new ReadableStream({
      start: (controller): void => {
        controller.enqueue(new TextEncoder().encode('{"data":{"id":"nequi_test_'));
      },
      pull: (controller): void => {
        controller.error(new TypeError("network connection was lost"));
      },
    })
  );

const transientReads = [
  {
    name: "a rejected request",
    failure: "transport",
    response: (): Promise<Response> => Promise.reject(new Error()),
  },
  {
    name: "a request that outlives its limit",
    failure: "timeout",
    response: (): Promise<Response> => Promise.withResolvers<Response>().promise,
  },
  {
    name: "a response cut off mid-body",
    failure: "transport",
    response: (): Promise<Response> => Promise.resolve(cutOffResponse()),
  },
  {
    name: "HTTP 408",
    failure: "408",
    response: (): Promise<Response> => Promise.resolve(new Response(null, { status: 408 })),
  },
  {
    name: "HTTP 429",
    failure: "429",
    response: (): Promise<Response> => Promise.resolve(new Response(null, { status: 429 })),
  },
  {
    name: "HTTP 503",
    failure: "5xx",
    response: (): Promise<Response> => Promise.resolve(new Response(null, { status: 503 })),
  },
] as const;

transientReads.forEach(({ name, failure, response }) => {
  effectIt.effect(`keeps waiting after ${name} and admits the next approval`, () =>
    Effect.gen(function* () {
      const awaiting = Promise.withResolvers<void>();
      const awaitingCalls = vi.fn(() => awaiting.resolve());
      let requests = 0;

      const fiber = yield* Effect.forkChild(
        withApprovedNequiWithWompi(
          {
            publicKey: "pub_test_example",
            phoneNumber: Redacted.make("3991111111"),
            clearPhone: () => undefined,
            onAwaiting: awaitingCalls,
            fetchImplementation: () => {
              requests++;

              if (requests === 2) return response();

              return Promise.resolve(tokenResponse(requests === 1 ? "PENDING" : "APPROVED"));
            },
          },
          (token) => token.pipe(Redacted.value, Effect.succeed)
        ),
        { startImmediately: true }
      );

      yield* Effect.tryPromise(() => awaiting.promise);
      yield* TestClock.adjust("21 seconds");
      deepStrictEqual(yield* Fiber.await(fiber), Exit.succeed("nequi_test_example"));
      expect(requests).toBe(3);
      expect(awaitingCalls).toHaveBeenCalledTimes(1);
      expect(yield* TestConsole.infoLines).toEqual([
        "fidy.browser.transport",
        {
          component: "browser",
          operation: "browser.transport",
          boundary: "wompi-nequi-status",
          outcome: "tolerated",
          error: failure,
        },
      ]);
    })
  );
});

effectIt.effect("expires an authorization whose status reads keep failing transiently", () =>
  Effect.gen(function* () {
    const awaiting = Promise.withResolvers<void>();
    const consumer = vi.fn(() => Effect.void);
    let requests = 0;

    const fiber = yield* Effect.forkChild(
      withApprovedNequiWithWompi(
        {
          publicKey: "pub_test_example",
          phoneNumber: Redacted.make("3991111111"),
          clearPhone: () => undefined,
          onAwaiting: () => awaiting.resolve(),
          fetchImplementation: () => {
            requests++;

            return requests === 1
              ? Promise.resolve(tokenResponse("PENDING"))
              : Promise.resolve(new Response(null, { status: 503 }));
          },
        },
        consumer
      ),
      { startImmediately: true }
    );

    yield* Effect.tryPromise(() => awaiting.promise);
    yield* TestClock.adjust("5 minutes");
    deepStrictEqual(
      yield* Fiber.await(fiber),
      Exit.fail(new NequiAuthorizationFailed({ reason: "expired" }))
    );
    expect(requests).toBe(100);
    expect(consumer).not.toHaveBeenCalled();
    expect(yield* TestConsole.infoLines).toHaveLength(198);
  })
);

[
  {
    name: "an oversized response",
    response: (): Response => new Response("x".repeat(16_385)),
  },
  { name: "HTTP 404", response: (): Response => new Response(null, { status: 404 }) },
  {
    name: "a redirect",
    response: (): Response =>
      new Response(null, { status: 302, headers: { location: "https://example.com/" } }),
  },
].forEach(({ name, response }) => {
  effectIt.effect(`fails a pending authorization at once after ${name}`, () =>
    Effect.gen(function* () {
      const awaiting = Promise.withResolvers<void>();
      let requests = 0;

      const fiber = yield* Effect.forkChild(
        withApprovedNequiWithWompi(
          {
            publicKey: "pub_test_example",
            phoneNumber: Redacted.make("3991111111"),
            clearPhone: () => undefined,
            onAwaiting: () => awaiting.resolve(),
            fetchImplementation: () => {
              requests++;

              return Promise.resolve(requests === 1 ? tokenResponse("PENDING") : response());
            },
          },
          (token) => token.pipe(Redacted.value, Effect.succeed)
        ),
        { startImmediately: true }
      );

      yield* Effect.tryPromise(() => awaiting.promise);
      yield* TestClock.adjust("3 seconds");
      deepStrictEqual(
        yield* Fiber.await(fiber),
        Exit.fail(new NequiAuthorizationFailed({ reason: "unavailable" }))
      );
      expect(requests).toBe(2);
    })
  );
});

transientReads.forEach(({ name, response }) => {
  effectIt.effect(`sends the authorization request once and fails after ${name}`, () =>
    Effect.gen(function* () {
      const provider = vi.fn(response);
      const awaiting = vi.fn();

      const fiber = yield* Effect.forkChild(
        withApprovedNequiWithWompi(
          {
            publicKey: "pub_test_example",
            phoneNumber: Redacted.make("3991111111"),
            clearPhone: () => undefined,
            onAwaiting: awaiting,
            fetchImplementation: provider,
          },
          (token) => token.pipe(Redacted.value, Effect.succeed)
        ),
        { startImmediately: true }
      );

      yield* TestClock.adjust("5 minutes");
      deepStrictEqual(
        yield* Fiber.await(fiber),
        Exit.fail(new NequiAuthorizationFailed({ reason: "unavailable" }))
      );
      expect(provider).toHaveBeenCalledTimes(1);
      expect(awaiting).not.toHaveBeenCalled();
    })
  );
});

effectIt.effect("aborts the in-flight provider request when authorization is interrupted", () =>
  Effect.gen(function* () {
    const started = Promise.withResolvers<void>();
    const requested = Promise.withResolvers<Response>();
    let aborted = false;

    const fiber = yield* Effect.forkChild(
      withApprovedNequiWithWompi(
        {
          publicKey: "pub_test_example",
          phoneNumber: Redacted.make("3991111111"),
          fetchImplementation: (_url, init) => {
            init?.signal?.addEventListener("abort", () => {
              aborted = true;
              requested.reject(new Error("CANARY-provider-failure"));
            });
            started.resolve();

            return requested.promise;
          },
          clearPhone: () => undefined,
          onAwaiting: () => undefined,
        },
        (token) => token.pipe(Redacted.value, Effect.succeed)
      ),
      { startImmediately: true }
    );

    yield* Effect.tryPromise(() => started.promise);
    yield* Fiber.interrupt(fiber);
    const result = yield* Fiber.await(fiber);
    expect(aborted).toBe(true);
    expect(Exit.isFailure(result) && Cause.hasInterrupts(result.cause)).toBe(true);
    expect(String(result)).not.toContain("CANARY");
  })
);

it("borrows approval once, wipes its token on consumer failure and never shows awaiting", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const awaiting = vi.fn();
      const clearPhone = vi.fn();
      const borrowed: Array<Redacted.Redacted<string>> = [];
      const consumerFailure = new Error("synthetic submission failure");

      const result = yield* Effect.exit(
        withApprovedNequiWithWompi(
          {
            publicKey: "pub_test_example",
            phoneNumber: Redacted.make("3991111111"),
            fetchImplementation: () => Promise.resolve(tokenResponse("APPROVED")),
            clearPhone,
            onAwaiting: awaiting,
          },
          (token) => {
            borrowed.push(token);
            expect(Redacted.value(token)).toBe("nequi_test_example");

            return Effect.fail(consumerFailure);
          }
        )
      );

      deepStrictEqual(result, Exit.fail(consumerFailure));
      expect(borrowed).toHaveLength(1);

      for (const token of borrowed) expect(() => Redacted.value(token)).toThrow();
      expect(clearPhone).toHaveBeenCalledTimes(1);
      expect(awaiting).not.toHaveBeenCalled();
    })
  ));

(["APPROVED", "PENDING"] as const).forEach((status) => {
  effectIt.effect(`evaluates a ${status} response read just before the lifetime ends`, () =>
    Effect.gen(function* () {
      let requests = 0;
      const consumer = vi.fn(() => Effect.succeed("submitted once"));

      const fiber = yield* Effect.forkChild(
        withApprovedNequiWithWompi(
          {
            publicKey: "pub_test_example",
            phoneNumber: Redacted.make("3991111111"),
            clearPhone: () => undefined,
            onAwaiting: () => undefined,
            fetchImplementation: () => {
              requests++;

              return Promise.resolve(tokenResponse(requests === 100 ? status : "PENDING"));
            },
          },
          consumer
        ),
        { startImmediately: true }
      );

      yield* TestClock.adjust("297 seconds");
      expect(requests).toBe(100);
      yield* TestClock.adjust("3 seconds");
      deepStrictEqual(
        yield* Fiber.await(fiber),
        status === "APPROVED"
          ? Exit.succeed("submitted once")
          : Exit.fail(new NequiAuthorizationFailed({ reason: "expired" }))
      );
      expect(requests).toBe(100);
      expect(consumer).toHaveBeenCalledTimes(status === "APPROVED" ? 1 : 0);
    })
  );
});

effectIt.effect(
  "includes POST time in the original deadline and aborts an unresolved final lookup",
  () =>
    Effect.gen(function* () {
      const post = Promise.withResolvers<Response>();
      const started = Promise.withResolvers<void>();
      const consumer = vi.fn(() => Effect.void);
      const phoneNumber = Redacted.make("3991111111");
      const clearPhone = vi.fn();
      let requests = 0;
      let lastSignal: Option.Option<AbortSignal> = Option.none();

      const fiber = yield* Effect.forkChild(
        withApprovedNequiWithWompi(
          {
            publicKey: "pub_test_example",
            phoneNumber,
            clearPhone,
            onAwaiting: () => undefined,
            fetchImplementation: (_url, init) => {
              requests++;

              if (requests === 1) {
                started.resolve();

                return post.promise;
              }

              lastSignal = Option.fromNullishOr(init?.signal);

              return requests === 97
                ? Promise.withResolvers<Response>().promise
                : Promise.resolve(tokenResponse("PENDING"));
            },
          },
          consumer
        ),
        { startImmediately: true }
      );

      yield* Effect.tryPromise(() => started.promise);
      yield* TestClock.adjust("10 seconds");
      post.resolve(tokenResponse("PENDING"));
      yield* TestClock.adjust("290 seconds");
      deepStrictEqual(
        yield* Fiber.await(fiber),
        Exit.fail(new NequiAuthorizationFailed({ reason: "expired" }))
      );
      expect(requests).toBe(97);
      expect(Option.map(lastSignal, (signal) => signal.aborted)).toEqual(Option.some(true));
      expect(clearPhone).toHaveBeenCalledTimes(1);
      expect(() => Redacted.value(phoneNumber)).toThrow();
      expect(consumer).not.toHaveBeenCalled();
    })
);

effectIt.effect(
  "bounds an unresolved provider POST to fifteen seconds without admitting a consumer",
  () =>
    Effect.gen(function* () {
      const started = Promise.withResolvers<void>();
      const consumer = vi.fn(() => Effect.void);
      const clearPhone = vi.fn();
      let signal: Option.Option<AbortSignal> = Option.none();

      const fiber = yield* Effect.forkChild(
        withApprovedNequiWithWompi(
          {
            publicKey: "pub_test_example",
            phoneNumber: Redacted.make("3991111111"),
            clearPhone,
            onAwaiting: () => undefined,
            fetchImplementation: (_url, init) => {
              signal = Option.fromNullishOr(init?.signal);
              started.resolve();

              return Promise.withResolvers<Response>().promise;
            },
          },
          consumer
        ),
        { startImmediately: true }
      );

      yield* Effect.tryPromise(() => started.promise);
      yield* TestClock.adjust("15 seconds");
      deepStrictEqual(
        yield* Fiber.await(fiber),
        Exit.fail(new NequiAuthorizationFailed({ reason: "unavailable" }))
      );
      expect(Option.map(signal, (signal) => signal.aborted)).toEqual(Option.some(true));
      expect(consumer).not.toHaveBeenCalled();
      expect(clearPhone).toHaveBeenCalledTimes(1);
    })
);

effectIt.effect(
  "keeps consumer work outside authorization expiry and wipes its token on interruption",
  () =>
    Effect.gen(function* () {
      const admitted = Promise.withResolvers<void>();
      const borrowed: Array<Redacted.Redacted<string>> = [];

      const fiber = yield* Effect.forkChild(
        withApprovedNequiWithWompi(
          {
            publicKey: "pub_test_example",
            phoneNumber: Redacted.make("3991111111"),
            clearPhone: () => undefined,
            onAwaiting: () => undefined,
            fetchImplementation: () => Promise.resolve(tokenResponse("APPROVED")),
          },
          (token) => {
            borrowed.push(token);
            admitted.resolve();

            return Effect.never;
          }
        ),
        { startImmediately: true }
      );

      yield* Effect.tryPromise(() => admitted.promise);
      yield* TestClock.adjust("6 minutes");

      for (const token of borrowed) expect(Redacted.value(token)).toBe("nequi_test_example");
      yield* Fiber.interrupt(fiber);
      const result = yield* Fiber.await(fiber);
      expect(Exit.isFailure(result) && Cause.hasInterrupts(result.cause)).toBe(true);

      for (const token of borrowed) expect(() => Redacted.value(token)).toThrow();
    })
);

effectIt.effect(
  "cancels a blocked response reader and suppresses late approval after disposal",
  () =>
    Effect.gen(function* () {
      const reading = Promise.withResolvers<void>();
      const consumer = vi.fn(() => Effect.void);
      const clearPhone = vi.fn();
      let cancellations = 0;

      const body = new ReadableStream<Uint8Array>({
        pull: (): void => {
          reading.resolve();
        },
        cancel: (): void => {
          cancellations++;
        },
      });

      const phoneNumber = Redacted.make("3991111111");

      const fiber = yield* Effect.forkChild(
        withApprovedNequiWithWompi(
          {
            publicKey: "pub_test_example",
            phoneNumber,
            clearPhone,
            onAwaiting: () => undefined,
            fetchImplementation: () => Promise.resolve(new Response(body)),
          },
          consumer
        ),
        { startImmediately: true }
      );

      yield* Effect.tryPromise(() => reading.promise);
      yield* Fiber.interrupt(fiber);
      expect(cancellations).toBe(1);
      expect(body.locked).toBe(false);
      expect(consumer).not.toHaveBeenCalled();
      expect(clearPhone).toHaveBeenCalledTimes(1);
      expect(() => Redacted.value(phoneNumber)).toThrow();
    })
);

effectIt.effect("contains throwing progress callbacks while consuming only matching approval", () =>
  Effect.gen(function* () {
    const awaiting = Promise.withResolvers<void>();

    const provider = vi
      .fn()
      .mockResolvedValueOnce(tokenResponse("PENDING"))
      .mockResolvedValueOnce(tokenResponse("APPROVED"));

    const consumer = vi.fn(() => Effect.succeed("submission remains separate"));

    const fiber = yield* Effect.forkChild(
      withApprovedNequiWithWompi(
        {
          publicKey: "pub_test_example",
          phoneNumber: Redacted.make("3991111111"),
          clearPhone: () => {
            throw new Error("synthetic clear failure");
          },
          onAwaiting: () => {
            awaiting.resolve();
            throw new Error("synthetic progress failure");
          },
          fetchImplementation: provider,
        },
        consumer
      ),
      { startImmediately: true }
    );

    yield* Effect.tryPromise(() => awaiting.promise);
    yield* TestClock.adjust("3 seconds");
    deepStrictEqual(yield* Fiber.await(fiber), Exit.succeed("submission remains separate"));
    expect(provider).toHaveBeenCalledTimes(2);
    expect(consumer).toHaveBeenCalledTimes(1);
  })
);

effectIt.effect(
  "rechecks the absolute deadline after provider parsing before borrowing approval",
  () =>
    Effect.gen(function* () {
      const clock = yield* Clock.Clock;
      let now = 0;
      const consumer = vi.fn(() => Effect.void);

      const result = yield* Effect.exit(
        withApprovedNequiWithWompi(
          {
            publicKey: "pub_test_example",
            phoneNumber: Redacted.make("3991111111"),
            clearPhone: () => undefined,
            onAwaiting: () => undefined,
            fetchImplementation: () => {
              now = 300_000;

              return Promise.resolve(tokenResponse("APPROVED"));
            },
          },
          consumer
        ).pipe(
          Effect.provideService(Clock.Clock, {
            currentTimeMillisUnsafe: clock.currentTimeMillisUnsafe.bind(clock),
            currentTimeMillis: Effect.sync(() => now),
            currentTimeNanosUnsafe: clock.currentTimeNanosUnsafe.bind(clock),
            currentTimeNanos: clock.currentTimeNanos,
            monotonicTimeNanosUnsafe: clock.monotonicTimeNanosUnsafe.bind(clock),
            monotonicTimeNanos: clock.monotonicTimeNanos,
            sleep: clock.sleep.bind(clock),
          })
        )
      );

      deepStrictEqual(result, Exit.fail(new NequiAuthorizationFailed({ reason: "expired" })));
      expect(consumer).not.toHaveBeenCalled();
    })
);
