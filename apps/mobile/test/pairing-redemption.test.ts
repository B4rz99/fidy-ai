import {
  type Cause,
  DateTime,
  Effect,
  Fiber,
  Layer,
  Logger,
  Option,
  Predicate,
  Redacted,
  Result,
  Schema,
  type Scope,
} from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { SessionFailure, type SessionState, SignedIn, SignedInUser } from "@/session/contract";
import { ApiOrigin, WebSessionOwner } from "@/session/owner";
import { BearerCustody } from "@/session/custody";
import { SecureStorage } from "@/session/secure-storage";
import { BearerTransport, fetchHttpClient } from "@/transport/http";
import { invalidBody } from "./pairing-proxy";

const seconds = 1_000;

const verifier = "v".repeat(43);

const bearer = "b".repeat(43);

const user = {
  id: "10000000-0000-4000-8000-000000000001",
  serviceMarket: "CO",
  locale: "es-CO",
  timeZone: "America/Bogota",
} as const;

const signedIn = SignedIn.make({ user: Schema.decodeSync(SignedInUser)(user) });

type Delivery =
  | "answered"
  | "late"
  | "late-pending"
  | "unreachable"
  | "silent"
  | "unavailable"
  | "bad-gateway"
  | "cut-off"
  | "slowed"
  | "unreadable"
  | "not-found"
  | "refused"
  | "response-lost";

type PairingServer = Readonly<{
  fetch: typeof globalThis.fetch;
  pollSeconds: () => ReadonlyArray<number>;
}>;

const unreachable = (): Promise<Response> =>
  Promise.reject(new TypeError("Network request failed"));

const silent = (): Promise<Response> => Effect.runPromise(Effect.never);

const epochMillis = (): number => DateTime.toEpochMillis(DateTime.nowUnsafe());

const cutOff = (): Response =>
  new Response(
    new ReadableStream({
      start: (controller): void => {
        controller.enqueue(new TextEncoder().encode('{"status":'));
      },
      pull: (controller): void => {
        controller.error(new TypeError("network connection was lost"));
      },
    }),
    { status: 202, headers: { "content-type": "application/json" } }
  );

const refusedPairing = (): Response => Response.json(invalidBody, { status: 400 });

const pendingPairing = (): Response =>
  Response.json(
    {
      status: "pending_approval",
      expiresAt: DateTime.formatIso(DateTime.nowUnsafe()),
      pollingIntervalSeconds: 5,
    },
    { status: 202 }
  );

const late = (answer: () => Response): Promise<Response> =>
  Effect.runPromise(Effect.sync(answer).pipe(Effect.delay("2 seconds")));

const pairingServer = (
  deliveries: ReadonlyArray<Delivery>,
  lifetimeSeconds: number
): PairingServer => {
  const startedAt = epochMillis();
  const polledAt: Array<number> = [];
  let consumed = false;

  const redeem = (): Response => {
    if (consumed) return refusedPairing();
    consumed = true;

    return Response.json({ status: "authenticated", session: bearer });
  };

  const deliver: Readonly<Record<Delivery, () => Promise<Response>>> = {
    answered: () => Promise.resolve(redeem()),
    late: () => late(redeem),
    "late-pending": () => late(pendingPairing),
    unreachable,
    silent,
    unavailable: () => Promise.resolve(Response.json({ status: "unavailable" }, { status: 503 })),
    "bad-gateway": () => Promise.resolve(new Response("<html></html>", { status: 502 })),
    "cut-off": () => Promise.resolve(cutOff()),
    slowed: () =>
      Promise.resolve(
        Response.json({ error: { code: "rate_limited", retryAfterSeconds: 10 } }, { status: 429 })
      ),
    unreadable: () => Promise.resolve(Response.json({ status: "unknown" })),
    "not-found": () => Promise.resolve(new Response(null, { status: 404 })),
    refused: () => Promise.resolve(refusedPairing()),
    "response-lost": () => {
      redeem();

      return unreachable();
    },
  };

  const answer = (target: string | URL | Request): Promise<Response> => {
    const url = new URL(Predicate.isString(target) || "href" in target ? target : target.url);

    switch (url.pathname) {
      case "/app/pairings":
        return Promise.resolve(
          Response.json({
            pairingId: "30000000-0000-4000-8000-000000000001",
            privateVerifier: verifier,
            publicCode: "BCDF-GHJK",
            confirmationNumber: 47,
            expiresAt: DateTime.formatIso(
              DateTime.makeUnsafe(startedAt + lifetimeSeconds * seconds)
            ),
            pollingIntervalSeconds: 5,
          })
        );
      case "/app/pairings/redeem":
        polledAt.push(Math.floor((epochMillis() - startedAt) / seconds));

        return deliver[deliveries[polledAt.length - 1] ?? "answered"]();
      case "/user":
        return Promise.resolve(
          Response.json({
            data: {
              ...user,
              createdAt: "2026-01-01T00:00:00.000Z",
              trialPeriod: {
                startedAt: "2026-01-01T00:00:00.000Z",
                endsAt: "2026-01-08T00:00:00.000Z",
              },
            },
            next: [],
          })
        );
      default:
        return Promise.reject(new Error(`Unexpected request ${url.pathname}`));
    }
  };

  return {
    fetch: Object.assign(answer, { preconnect: (): void => undefined }),
    pollSeconds: () => polledAt,
  };
};

afterEach(() => {
  vi.useRealTimers();
});

const elapse = (elapsedSeconds: number): Effect.Effect<void, Cause.UnknownError> =>
  Effect.tryPromise(() => vi.advanceTimersByTimeAsync(elapsedSeconds * seconds)).pipe(
    Effect.asVoid
  );

const Printed = Schema.fromJsonString(Schema.Unknown);

const startedLogin = Effect.fn(function* (
  deliveries: ReadonlyArray<Delivery>,
  lifetimeSeconds: number = 600
) {
  vi.useFakeTimers();
  const server = pairingServer(deliveries, lifetimeSeconds);
  const logged: Array<unknown> = [];

  const services = yield* Layer.build(
    WebSessionOwner.layer.pipe(
      Layer.provide(BearerTransport.layer),
      Layer.provide(BearerCustody.bearerSource),
      Layer.provide(BearerCustody.layer),
      Layer.provideMerge(SecureStorage.memory),
      Layer.provide(fetchHttpClient(server.fetch)),
      Layer.provide(Layer.succeed(ApiOrigin, "https://api.test.fidyapp.com"))
    )
  );

  const attempt = yield* Effect.gen(function* () {
    const owner = yield* WebSessionOwner;
    const storage = yield* SecureStorage;
    const outcome = yield* Effect.result(owner.login(() => Effect.void, "final"));

    return {
      outcome,
      stored: Option.map(yield* storage.read, ({ bearer }) => Redacted.value(bearer)),
    };
  }).pipe(
    Effect.provideContext(services),
    Effect.provideService(
      Logger.CurrentLoggers,
      new Set([Logger.make<unknown, void>(({ message }) => logged.push(message))])
    ),
    Effect.forkScoped
  );

  return {
    settled: (): boolean => Option.isSome(Option.fromNullishOr(attempt.pollUnsafe())),
    attempt: Fiber.join(attempt),
    pollSeconds: server.pollSeconds,
    warnings: (): ReadonlyArray<unknown> => logged,
  };
});

const failed = (reason: SessionFailure["reason"]): Result.Result<SessionState, SessionFailure> =>
  Result.fail(SessionFailure.make({ reason }));

const journey = <E>(body: Effect.Effect<void, E, Scope.Scope>): Promise<void> =>
  body.pipe(Effect.scoped, Effect.runPromise);

it.each([
  { failure: "unreachable", nextPoll: 5 },
  { failure: "unavailable", nextPoll: 5 },
  { failure: "bad-gateway", nextPoll: 5 },
  { failure: "cut-off", nextPoll: 5 },
  { failure: "silent", nextPoll: 20 },
] as const)("signs in although a redemption poll was $failure", ({ failure, nextPoll }) =>
  journey(
    Effect.gen(function* () {
      const login = yield* startedLogin([failure]);

      yield* elapse(nextPoll - 1);
      expect(login.settled()).toBe(false);
      expect(login.pollSeconds()).toEqual([0]);

      yield* elapse(1);
      expect(yield* login.attempt).toEqual({
        outcome: Result.succeed(signedIn),
        stored: Option.some(bearer),
      });
      expect(login.pollSeconds()).toEqual([0, nextPoll]);
      expect(login.warnings()).toHaveLength(1);
    })
  )
);

it("reports a refusal after the only bearer disclosure was lost", () =>
  journey(
    Effect.gen(function* () {
      const login = yield* startedLogin(["response-lost"]);

      yield* elapse(5);
      expect(yield* login.attempt).toEqual({
        outcome: failed("RefusedAfterLostAnswer"),
        stored: Option.none(),
      });
      expect(login.pollSeconds()).toEqual([0, 5]);

      const printed = yield* Schema.encodeEffect(Printed)(login.warnings());

      expect(login.warnings()).toHaveLength(2);
      expect(printed).not.toContain(verifier);
      expect(printed).not.toContain(bearer);
    })
  ));

it.each([
  { delivery: "refused", reason: "PairingRefused" },
  { delivery: "unreadable", reason: "Unavailable" },
  { delivery: "not-found", reason: "Unavailable" },
] as const)(
  "ends the login at the first poll as $reason when it was $delivery",
  ({ delivery, reason }) =>
    journey(
      Effect.gen(function* () {
        const login = yield* startedLogin([delivery]);

        yield* elapse(60);
        expect((yield* login.attempt).outcome).toEqual(failed(reason));
        expect(login.pollSeconds()).toEqual([0]);
      })
    )
);

it("keeps the delay the server asked for after a poll fails", () =>
  journey(
    Effect.gen(function* () {
      const login = yield* startedLogin(["slowed", "unreachable"]);

      yield* elapse(20);
      expect((yield* login.attempt).outcome).toEqual(Result.succeed(signedIn));
      expect(login.pollSeconds()).toEqual([0, 10, 20]);
    })
  ));

it("expires on time when every poll fails and the last one is still unanswered", () =>
  journey(
    Effect.gen(function* () {
      const login = yield* startedLogin(["unreachable", "unavailable", "silent"], 17);

      yield* elapse(16);
      expect(login.settled()).toBe(false);

      yield* elapse(1);
      expect(yield* login.attempt).toEqual({
        outcome: failed("PairingExpired"),
        stored: Option.none(),
      });
      expect(login.pollSeconds()).toEqual([0, 5, 14]);
    })
  ));

it("asks for the last time early enough when the server answers slowly", () =>
  journey(
    Effect.gen(function* () {
      const login = yield* startedLogin(["late-pending", "late"], 15);

      yield* elapse(15);
      expect((yield* login.attempt).outcome).toEqual(Result.succeed(signedIn));
      expect(login.pollSeconds()).toEqual([0, 12]);
    })
  ));

it("never asks sooner than the server allows, even when the code is about to expire", () =>
  journey(
    Effect.gen(function* () {
      const login = yield* startedLogin(["slowed"], 10);

      yield* elapse(10);
      expect((yield* login.attempt).outcome).toEqual(failed("PairingExpired"));
      expect(login.pollSeconds()).toEqual([0]);
    })
  ));
