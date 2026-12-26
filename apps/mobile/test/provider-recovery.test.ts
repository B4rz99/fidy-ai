import { type Cause, DateTime, Effect, Fiber, Layer, Option, Predicate, Redacted } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import {
  AppleSignIn,
  AppleSigned,
  type AuthenticationState,
  type Provider,
  ProviderSheet,
  RecoveryClipboard,
  Refused,
  SheetReturned,
  Unavailable,
  Uncertain,
  choosingLogin,
} from "@/features/authentication/contract";
import { OpenedPage } from "@/commands/opened-page.fixture";
import { AuthenticationModel } from "@/features/authentication/model";
import { ApiOrigin, WebSessionOwner } from "@/session/owner";
import { BearerCustody } from "@/session/custody";
import { SecureStorage } from "@/session/secure-storage";
import { BearerTransport, fetchHttpClient } from "@/transport/http";
import { invalidBody } from "./pairing-proxy";

const seconds = 1_000;

const oneUseToken = "t".repeat(43);

type Answer = () => Promise<Response>;

const answers =
  (body: unknown, status = 200): Answer =>
  () =>
    Promise.resolve(Response.json(body, { status }));

const limited = answers({ error: { code: "rate_limited", retryAfterSeconds: 7 } }, 429);

const refused = answers({ status: "invalid" }, 400);

const pairingRefused = answers(invalidBody, 400);

const verified = answers({ status: "verified" });

const approved = answers({ status: "approved" });

const unavailable = answers({ status: "unavailable" }, 503);

const unreachable: Answer = () => Promise.reject(new TypeError("Network request failed"));

type Script = Readonly<Record<string, ReadonlyArray<Answer>>>;

type AuthenticationServer = Readonly<{
  fetch: typeof globalThis.fetch;
  requestedAt: (path: string) => ReadonlyArray<number>;
}>;

const authenticationServer = (script: Script): AuthenticationServer => {
  const startedAt = DateTime.toEpochMillis(DateTime.nowUnsafe());
  const requests: Array<Readonly<{ path: string; second: number }>> = [];

  const requestedAt = (path: string): ReadonlyArray<number> =>
    requests.flatMap((request) => (request.path === path ? [request.second] : []));

  const fixed = new Map<string, Answer>([
    [
      "/app/pairings",
      answers({
        pairingId: "30000000-0000-4000-8000-000000000001",
        privateVerifier: "v".repeat(43),
        publicCode: "BCDF-GHJK",
        confirmationNumber: 47,
        expiresAt: DateTime.formatIso(DateTime.makeUnsafe(startedAt + 60 * seconds)),
        pollingIntervalSeconds: 5,
      }),
    ],
    ["/app/pairings/redeem", answers({ status: "authenticated", session: "b".repeat(43) })],
    ["/app/providers/google/start", answers({ ticket: oneUseToken })],
    ["/app/providers/apple/start", answers({ nonce: oneUseToken })],
    [
      "/user",
      answers({
        data: {
          id: "10000000-0000-4000-8000-000000000001",
          serviceMarket: "CO",
          locale: "es-CO",
          timeZone: "America/Bogota",
          createdAt: "2026-01-01T00:00:00.000Z",
          trialPeriod: {
            startedAt: "2026-01-01T00:00:00.000Z",
            endsAt: "2026-01-08T00:00:00.000Z",
          },
        },
        next: [],
      }),
    ],
  ]);

  const answer = (target: string | URL | Request): Promise<Response> => {
    const url = new URL(Predicate.isString(target) || "href" in target ? target : target.url);
    const path = url.pathname;

    requests.push({
      path,
      second: Math.floor((DateTime.toEpochMillis(DateTime.nowUnsafe()) - startedAt) / seconds),
    });

    const scripted = script[path];
    const next = scripted?.[requestedAt(path).length - 1] ?? scripted?.at(-1) ?? fixed.get(path);

    return next === undefined ? Promise.reject(new Error(`Unexpected ${path}`)) : next();
  };

  return { fetch: Object.assign(answer, { preconnect: (): void => undefined }), requestedAt };
};

afterEach(() => {
  vi.useRealTimers();
});

const elapse = (elapsedSeconds: number): Effect.Effect<void, Cause.UnknownError> =>
  Effect.tryPromise(() => vi.advanceTimersByTimeAsync(elapsedSeconds * seconds)).pipe(
    Effect.asVoid
  );

const surfaces = {
  sheet: ProviderSheet.of({
    open: () =>
      Effect.succeed(SheetReturned.make({ url: `fidy://auth/return?proof=${oneUseToken}` })),
  }),
  apple: AppleSignIn.of({
    signIn: () =>
      Effect.succeed(
        AppleSigned.make({ identityToken: Redacted.make("header.payload.signature") })
      ),
  }),
};

type Outcome = Readonly<{ state: AuthenticationState; signedIn: boolean }>;

const attemptWith = Effect.fn(function* (provider: Provider, script: Script) {
  vi.useFakeTimers();
  const server = authenticationServer(script);

  const services = yield* Layer.build(
    AuthenticationModel.layer.pipe(
      Layer.provide(Layer.merge(OpenedPage.fixture, RecoveryClipboard.memory)),
      Layer.provideMerge(WebSessionOwner.layer),
      Layer.provide(BearerTransport.layer),
      Layer.provide(BearerCustody.supplyingTransport),
      Layer.provideMerge(SecureStorage.memory),
      Layer.provide(fetchHttpClient(server.fetch)),
      Layer.provide(Layer.succeed(ApiOrigin, "https://api.test.fidyapp.com"))
    )
  );

  const attempt = yield* Effect.gen(function* () {
    const model = yield* AuthenticationModel;
    const storage = yield* SecureStorage;

    yield* model.continueWith(provider, surfaces);

    return {
      state: yield* model.state,
      signedIn: Option.isSome(yield* storage.read),
    } satisfies Outcome;
  }).pipe(Effect.provideContext(services), Effect.forkScoped);

  return { outcome: Fiber.join(attempt), requestedAt: server.requestedAt };
});

const statusPath = "/app/providers/google/status";

const completePath = "/app/providers/google/complete";

const redeemPath = "/app/pairings/redeem";

const signedInOutcome: Outcome = { state: choosingLogin, signedIn: true };

it.each([
  { failure: "limited", answer: limited, nextRead: 7 },
  { failure: "unavailable", answer: unavailable, nextRead: 5 },
  { failure: "unreachable", answer: unreachable, nextRead: 5 },
])("signs in although the status read was $failure", ({ answer, nextRead }) =>
  Effect.gen(function* () {
    const login = yield* attemptWith("google", {
      [statusPath]: [answer, verified],
      [completePath]: [approved],
    });

    yield* elapse(nextRead);
    expect(yield* login.outcome).toEqual(signedInOutcome);
    expect(login.requestedAt(statusPath)).toEqual([0, nextRead]);
  }).pipe(Effect.scoped, Effect.runPromise)
);

it.each([
  { provider: "google", path: completePath },
  { provider: "apple", path: "/app/providers/apple/complete" },
] as const)("completes the $provider login once the limit reopens", ({ provider, path }) =>
  Effect.gen(function* () {
    const login = yield* attemptWith(provider, {
      [statusPath]: [verified],
      [path]: [limited, approved],
    });

    yield* elapse(7);
    expect(yield* login.outcome).toEqual(signedInOutcome);
    expect(login.requestedAt(path)).toEqual([0, 7]);
  }).pipe(Effect.scoped, Effect.runPromise)
);

it.each([
  { failure: "refused", answer: refused, notice: Refused.make({}) },
  { failure: "lost", answer: unreachable, notice: Uncertain.make({ provider: "google" }) },
])("sends a completion that was $failure only once", ({ answer, notice }) =>
  Effect.gen(function* () {
    const login = yield* attemptWith("google", {
      [statusPath]: [verified],
      [completePath]: [answer],
    });

    yield* elapse(60);
    expect(yield* login.outcome).toMatchObject({ state: { notice }, signedIn: false });
    expect(login.requestedAt(completePath)).toEqual([0]);
  }).pipe(Effect.scoped, Effect.runPromise)
);

it("asks the User to check the connection when the login is refused after a lost answer", () =>
  Effect.gen(function* () {
    const login = yield* attemptWith("google", {
      [statusPath]: [verified],
      [completePath]: [approved],
      [redeemPath]: [unreachable, pairingRefused],
    });

    yield* elapse(5);
    expect(yield* login.outcome).toMatchObject({
      state: { notice: Unavailable.make({}) },
      signedIn: false,
    });
    expect(login.requestedAt(redeemPath)).toEqual([0, 5]);
  }).pipe(Effect.scoped, Effect.runPromise));

it("stops reading the status when the pairing expires", () =>
  Effect.gen(function* () {
    const login = yield* attemptWith("google", { [statusPath]: [unreachable] });

    yield* elapse(60);
    expect(yield* login.outcome).toMatchObject({
      state: { notice: Uncertain.make({ provider: "google" }) },
      signedIn: false,
    });
    expect(login.requestedAt(statusPath).at(-1)).toBe(55);
    expect(login.requestedAt(completePath)).toEqual([]);
  }).pipe(Effect.scoped, Effect.runPromise));
