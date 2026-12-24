import { BunServices } from "@effect/platform-bun";
import { expect, it, vi } from "@effect/vitest";
import { StartedBrowserLoginPairing } from "@fidy/server/client";
import {
  Clock,
  DateTime,
  Deferred,
  Duration,
  Effect,
  Fiber,
  Layer,
  Option,
  Queue,
  Redacted,
  Schema,
  type Scope,
} from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { AtomRegistry } from "effect/reactivity";
import { AppState, ContinueWithWhatsApp, Login, State, runCommand } from "@/commands/catalog";
import { AppleSignIns } from "@/commands/apple-sign-in.fixture";
import { LoginApproval, postToFixture } from "@/commands/login-approval.fixture";
import { ProviderSheets } from "@/commands/provider-sheet.fixture";
import {
  Cancel,
  ChoosingLogin,
  CodeExpired,
  CodeRefused,
  Unavailable,
  WaitingForWhatsApp,
  choosingLogin,
} from "@/features/authentication/contract";
import {
  AuthenticationModel,
  authenticationAtom,
  codeValidityAtom,
} from "@/features/authentication/model";
import { WhatsApp, validityLeft } from "@/features/authentication/whatsapp";
import { SessionFailure, signedOut } from "@/session/contract";
import { SecureStorage, type StoredBearer } from "@/session/secure-storage";
import { requestDeadline } from "@/transport/http";
import { nativeHttpClient } from "@/runtime";
import { localApp, storedBearer, userStatus } from "./local-app";
import { LocalServerProcess, localServer } from "./local-server";
import {
  badGateway,
  cutConnection,
  invalid,
  limited,
  logoutPath,
  lostAnswer,
  noAnswer,
  oversized,
  pairingProxy,
  pending,
  redeemPath,
  startPath,
  unavailable,
  undecodable,
  userPath,
} from "./pairing-proxy";
import { makePollClock } from "./poll-clock";

const Projection = Schema.fromJsonString(AppState);

const messageIn = (url: string): string => new URL(url).searchParams.get("text") ?? "";

const waitingAppWith = Effect.fn(function* (storage: Layer.Layer<SecureStorage>) {
  const server = yield* localServer;
  const proxy = yield* pairingProxy(server.api);
  const inApp = yield* localApp({ api: proxy.api, fixtures: server.fixtures }, storage);
  const time = yield* makePollClock;
  const model = yield* inApp(AuthenticationModel.pipe(Effect.service));
  const approval = yield* inApp(LoginApproval.pipe(Effect.service));
  const messages: Array<string> = [];

  const waiting = model.state.pipe(
    Effect.filterOrElse(Schema.is(WaitingForWhatsApp), () =>
      Effect.die("The app is not waiting for WhatsApp")
    )
  );

  const approve = Effect.flatMap(waiting, ({ publicCode }) =>
    approval.approve(publicCode, "alice")
  );

  const tapAnotherNumber = Effect.gen(function* () {
    const { publicCode } = yield* waiting;

    yield* postToFixture({
      client: yield* HttpClient.HttpClient,
      url: new URL("/approve", server.fixtures),
      body: { publicCode, as: "alice", answer: "other" },
    });
  }).pipe(Effect.orDie, inApp);

  const supersede = Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.post(new URL(startPath, server.api));
    const newer = yield* HttpClientResponse.schemaBodyJson(StartedBrowserLoginPairing)(response);

    yield* approval.approve(newer.publicCode, "alice");
  }).pipe(Effect.orDie, inApp);

  const opening = (
    onOpen: Effect.Effect<unknown, SessionFailure>
  ): Effect.Effect<Fiber.Fiber<void>, never, Scope.Scope> =>
    Effect.gen(function* () {
      const opened = yield* Deferred.make<void>();

      const whatsapp = WhatsApp.of({
        open: (url) =>
          Effect.sync(() => messages.push(url)).pipe(
            Effect.andThen(Effect.orDie(onOpen)),
            Effect.andThen(Deferred.succeed(opened, undefined)),
            Effect.asVoid
          ),
      });

      const attempt = yield* model
        .continueWithWhatsApp(whatsapp)
        .pipe(Effect.provideService(Clock.Clock, time.clock), Effect.forkScoped);

      yield* opened.pipe(Deferred.await, Effect.raceFirst(Fiber.join(attempt)));

      return attempt;
    });

  return {
    server,
    proxy,
    inApp,
    time,
    model,
    approval,
    approve,
    supersede,
    tapAnotherNumber,
    messages,
    waiting,
    opening,
  };
});

const waitingApp = waitingAppWith(SecureStorage.memory);

const storageSlowToWrite = Effect.gen(function* () {
  const memory = yield* SecureStorage.makeMemory;
  const writing = yield* Deferred.make<void>();
  const observed = { writes: 0, pending: false, readWhilePending: false };

  const storage = SecureStorage.of({
    ...memory,
    read: Effect.suspend(() => {
      observed.readWhilePending ||= observed.pending;

      return memory.read;
    }),
    write: (bearer) =>
      Effect.suspend(() => {
        observed.writes += 1;

        if (observed.writes > 1) return memory.write(bearer);

        observed.pending = true;

        return Deferred.succeed(writing, undefined).pipe(
          Effect.andThen(Effect.never.pipe(Effect.interruptible, Effect.exit)),
          Effect.andThen(memory.write(bearer)),
          Effect.ensuring(
            Effect.sync(() => {
              observed.pending = false;
            })
          )
        );
      }),
  });

  return {
    layer: Layer.succeed(SecureStorage, storage),
    writing: Deferred.await(writing),
    readWhilePending: (): boolean => observed.readWhilePending,
  };
});

it.effect("the time left follows the code's expiry however long the app was away", () =>
  Effect.sync(() => {
    const expiresAt = DateTime.makeUnsafe("2026-12-24T12:10:00.000Z");

    const leftAt = (instant: string): string =>
      validityLeft({ expiresAt, now: DateTime.makeUnsafe(instant) });

    expect(leftAt("2026-12-24T11:59:58.600Z")).toBe("10:00");
    expect(leftAt("2026-12-24T12:00:00.000Z")).toBe("10:00");
    expect(leftAt("2026-12-24T12:00:01.400Z")).toBe("09:59");
    expect(leftAt("2026-12-24T12:09:51.000Z")).toBe("00:09");
    expect(leftAt("2026-12-24T12:40:00.000Z")).toBe("00:00");
  })
);

const fakeTimers = Effect.acquireRelease(
  Effect.sync(() => vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] })),
  () => Effect.sync(() => vi.useRealTimers())
);

it.effect("the time left counts down every second while the app waits for WhatsApp", () =>
  Effect.gen(function* () {
    const timers = yield* fakeTimers;
    const fields = StartedBrowserLoginPairing.fields;
    const shown = yield* Queue.unbounded<string>();

    timers.setSystemTime("2026-12-24T12:00:00.000Z");

    const registry = yield* Effect.acquireRelease(
      Effect.sync(() => AtomRegistry.make()),
      (made) => Effect.sync(() => made.dispose())
    );

    registry.set(
      authenticationAtom,
      WaitingForWhatsApp.make({
        publicCode: yield* Schema.decodeEffect(fields.publicCode)("BCDF-GHJK"),
        confirmationNumber: yield* Schema.decodeEffect(fields.confirmationNumber)(47),
        expiresAt: yield* Schema.decodeEffect(fields.expiresAt)("2026-12-24T12:00:03.000Z"),
      })
    );
    registry.subscribe(
      codeValidityAtom,
      (validity) => Option.map(validity, (left) => Queue.offerUnsafe(shown, left)),
      { immediate: true }
    );

    expect(yield* Queue.take(shown)).toBe("00:03");

    timers.advanceTimersByTime(1000);

    expect(yield* Queue.take(shown)).toBe("00:02");

    timers.advanceTimersByTime(1000);

    expect(yield* Queue.take(shown)).toBe("00:01");
  }).pipe(Effect.scoped)
);

it.layer(
  LocalServerProcess.layer.pipe(
    Layer.provideMerge(Layer.merge(BunServices.layer, nativeHttpClient))
  ),
  { excludeTestServices: true }
)("WhatsApp approval login against the local server", (it) => {
  it.effect("tapping the confirmation number in WhatsApp signs the User in", () =>
    Effect.gen(function* () {
      const server = yield* localServer;
      const inApp = yield* localApp(server);
      const signedIn = yield* inApp(runCommand(ContinueWithWhatsApp.make({ as: "alice" })));
      const bearer = (yield* inApp(storedBearer)).pipe(Option.getOrThrow, Redacted.value);

      expect(signedIn.session).toMatchObject({ user: { id: server.users.alice } });
      expect(signedIn.authentication).toEqual(choosingLogin);
      expect(yield* Schema.encodeEffect(Projection)(signedIn)).not.toContain(bearer);
    }).pipe(Effect.scoped)
  );

  it.effect("returning to WhatsApp reopens the same message for the same pairing", () =>
    Effect.gen(function* () {
      const { inApp, messages, model, opening, proxy, waiting } = yield* waitingApp;

      yield* opening(Effect.void);

      const shown = yield* waiting;
      const { publicCode } = shown;

      yield* model.reopenWhatsApp(
        WhatsApp.of({ open: (url) => Effect.asVoid(Effect.sync(() => messages.push(url))) })
      );

      expect(messages.map(messageIn)).toEqual([
        `Aprueba el código de inicio de sesión ${publicCode}`,
        `Aprueba el código de inicio de sesión ${publicCode}`,
      ]);
      expect(messages[0]).toMatch(/^https:\/\/wa\.me\/\d+\?text=[^+]+$/u);
      expect(proxy.requests(startPath)).toBe(1);

      const state = yield* inApp(runCommand(State.make({})));

      expect(state.authentication).toEqual(shown);
    }).pipe(Effect.scoped)
  );

  it.effect("an expired code returns to login and says the code expired", () =>
    Effect.gen(function* () {
      const { inApp, model, opening, time, waiting } = yield* waitingApp;

      const attempt = yield* opening(
        Effect.flatMap(waiting, ({ expiresAt }) =>
          time.moveTo(DateTime.subtract(expiresAt, { seconds: 3 }))
        )
      );

      expect(Duration.toSeconds(yield* time.nextPoll)).toBeLessThanOrEqual(2);
      expect(Duration.toSeconds(yield* time.nextPoll)).toBeLessThanOrEqual(1);

      yield* Fiber.join(attempt);

      expect(yield* model.state).toEqual(
        ChoosingLogin.make({ intent: "login", notice: CodeExpired.make({}) })
      );
      expect(Option.isNone(yield* inApp(storedBearer))).toBe(true);
    }).pipe(Effect.scoped)
  );

  it.effect("an approval given in the last seconds still signs the User in", () =>
    Effect.gen(function* () {
      const { approve, inApp, opening, proxy, time, waiting } = yield* waitingApp;
      proxy.answerNext(redeemPath, pending);

      const attempt = yield* opening(
        Effect.flatMap(waiting, ({ expiresAt }) =>
          time.moveTo(DateTime.subtract(expiresAt, { seconds: 3 }))
        )
      );

      yield* approve;
      yield* time.nextPoll;
      yield* Fiber.join(attempt);

      expect((yield* inApp(runCommand(State.make({})))).session._tag).toBe("SignedIn");
    }).pipe(Effect.scoped)
  );

  it.effect("polls that fail while the User is in WhatsApp do not end the login", () =>
    Effect.gen(function* () {
      const { approve, inApp, opening, proxy, server, time, waiting } = yield* waitingApp;

      proxy.answerNext(redeemPath, cutConnection, unavailable, badGateway);

      const attempt = yield* opening(approve);

      yield* time.nextPoll;
      yield* waiting;
      yield* time.nextPoll;
      yield* time.nextPoll;
      yield* Fiber.join(attempt);

      const signedIn = yield* inApp(runCommand(State.make({})));

      expect(signedIn.session).toMatchObject({ user: { id: server.users.alice } });
      expect(signedIn.authentication).toEqual(choosingLogin);
      expect(proxy.requests(redeemPath)).toBe(4);
    }).pipe(Effect.scoped)
  );

  it.effect("a poll the server leaves without an answer is asked again after its deadline", () =>
    Effect.gen(function* () {
      const { approve, inApp, opening, proxy, time } = yield* waitingApp;
      const unanswered = yield* proxy.askedNext(redeemPath, noAnswer);
      const attempt = yield* opening(approve);

      yield* unanswered.asked;
      yield* time.advance(requestDeadline);
      yield* time.nextPoll;
      yield* Fiber.join(attempt);

      expect((yield* inApp(runCommand(State.make({})))).session._tag).toBe("SignedIn");
    }).pipe(Effect.scoped)
  );

  it.effect("a login the server limits keeps waiting and signs the User in", () =>
    Effect.gen(function* () {
      const { approve, inApp, opening, proxy, time } = yield* waitingApp;

      proxy.answerNext(redeemPath, limited);

      const attempt = yield* opening(approve);

      yield* time.nextPoll;
      yield* Fiber.join(attempt);

      expect((yield* inApp(runCommand(State.make({})))).session._tag).toBe("SignedIn");
    }).pipe(Effect.scoped)
  );

  it.effect.each([
    { answer: "cannot read", given: undecodable },
    { answer: "finds too large", given: oversized },
  ])("a redemption answer the app $answer ends the login at once", ({ given }) =>
    Effect.gen(function* () {
      const { model, opening, proxy } = yield* waitingApp;

      proxy.answerNext(redeemPath, given);

      yield* Fiber.join(yield* opening(Effect.void));

      expect(yield* model.state).toMatchObject({ notice: Unavailable.make({}) });
      expect(proxy.requests(redeemPath)).toBe(1);
    }).pipe(Effect.scoped)
  );

  it.effect("a login whose session answer was lost asks to continue with WhatsApp again", () =>
    Effect.gen(function* () {
      const { approve, model, opening, proxy, time } = yield* waitingApp;

      proxy.answerNext(redeemPath, lostAnswer, limited);

      const attempt = yield* opening(approve);

      yield* time.nextPoll;
      yield* time.nextPoll;
      yield* time.nextPoll;
      yield* Fiber.join(attempt);

      expect(yield* model.state).toMatchObject({ notice: CodeRefused.make({}) });
      expect(proxy.requests(redeemPath)).toBe(4);
    }).pipe(Effect.scoped)
  );

  it.effect("a pairing the server keeps refusing returns to login as refused", () =>
    Effect.gen(function* () {
      const { approve, inApp, model, opening, supersede, time } = yield* waitingApp;

      const attempt = yield* opening(
        Effect.andThen(supersede, approve.pipe(Effect.flip, Effect.orDie))
      );

      yield* time.nextPoll;
      yield* Fiber.join(attempt);

      expect(yield* model.state).toMatchObject({ intent: "login", notice: CodeRefused.make({}) });
      expect(Option.isNone(yield* inApp(storedBearer))).toBe(true);
    }).pipe(Effect.scoped)
  );

  it.effect("tapping another number in WhatsApp returns to login as refused", () =>
    Effect.gen(function* () {
      const { inApp, model, opening, tapAnotherNumber, time } = yield* waitingApp;
      const attempt = yield* opening(tapAnotherNumber);

      yield* time.nextPoll;
      yield* Fiber.join(attempt);

      expect(yield* model.state).toMatchObject({ intent: "login", notice: CodeRefused.make({}) });
      expect(Option.isNone(yield* inApp(storedBearer))).toBe(true);
    }).pipe(Effect.scoped)
  );

  it.effect("a refusal answered while the approval is still being recorded is asked again", () =>
    Effect.gen(function* () {
      const { approve, inApp, opening, proxy, time } = yield* waitingApp;

      proxy.answerNext(redeemPath, invalid);

      const attempt = yield* opening(approve);

      yield* time.nextPoll;
      yield* Fiber.join(attempt);

      expect((yield* inApp(runCommand(State.make({})))).session._tag).toBe("SignedIn");
    }).pipe(Effect.scoped)
  );

  it.effect("a refusal the server took back does not count against a later one", () =>
    Effect.gen(function* () {
      const { approve, inApp, opening, proxy, time } = yield* waitingApp;

      proxy.answerNext(redeemPath, invalid, pending, invalid);

      const attempt = yield* opening(approve);

      yield* time.nextPoll.pipe(Effect.repeat({ times: 2 }), Effect.raceFirst(Fiber.join(attempt)));
      yield* Fiber.join(attempt);

      expect((yield* inApp(runCommand(State.make({})))).session._tag).toBe("SignedIn");
    }).pipe(Effect.scoped)
  );

  it.effect("a server that expires the code before the phone does still reads as expired", () =>
    Effect.gen(function* () {
      const { model, opening, proxy, time, waiting } = yield* waitingApp;

      proxy.answerNext(redeemPath, invalid);

      const attempt = yield* opening(
        Effect.flatMap(waiting, ({ expiresAt }) =>
          time.moveTo(DateTime.subtract(expiresAt, { seconds: 3 }))
        )
      );

      yield* time.nextPoll;
      yield* Fiber.join(attempt);

      expect(yield* model.state).toMatchObject({ notice: CodeExpired.make({}) });
    }).pipe(Effect.scoped)
  );

  it.effect("cancelling stops asking the server and a late approval signs nobody in", () =>
    Effect.gen(function* () {
      const { approval, inApp, model, opening, proxy, time, waiting } = yield* waitingApp;
      const attempt = yield* opening(Effect.void);
      const { publicCode } = yield* waiting;

      yield* time.waitingToPoll;

      expect(yield* time.pendingWaits).toBe(1);

      yield* runCommand(Cancel.make({})).pipe(inApp);
      yield* Fiber.join(attempt);

      expect(yield* model.state).toEqual(choosingLogin);
      expect(yield* time.pendingWaits).toBe(0);

      const asked = proxy.requests(redeemPath);

      yield* approval.approve(publicCode, "alice");
      yield* time.advance("1 minute");

      expect(proxy.requests(redeemPath)).toBe(asked);
      expect((yield* inApp(runCommand(State.make({})))).session).toEqual(signedOut);
      expect(Option.isNone(yield* inApp(storedBearer))).toBe(true);
    }).pipe(Effect.scoped)
  );

  it.effect("cancelling while the approved User is loading keeps no session", () =>
    Effect.gen(function* () {
      const { approve, inApp, model, opening, proxy, server } = yield* waitingApp;
      const loadingUser = yield* proxy.askedNext(userPath, noAnswer);
      const attempt = yield* opening(approve);

      yield* loadingUser.asked;

      const bearer = (yield* inApp(storedBearer)).pipe(Option.getOrThrow, Redacted.value);

      expect(yield* userStatus(server, bearer)).toBe(200);

      yield* model.cancel;
      yield* Fiber.join(attempt);

      expect(yield* userStatus(server, bearer)).toBe(401);
      expect(Option.isNone(yield* inApp(storedBearer))).toBe(true);

      const state = yield* inApp(runCommand(State.make({})));

      expect(state.session).toEqual(signedOut);
      expect(state.authentication).toEqual(choosingLogin);
    }).pipe(Effect.scoped)
  );

  it.effect("cancelling keeps no session even when the server never confirms its end", () =>
    Effect.gen(function* () {
      const { approve, inApp, model, opening, proxy, time } = yield* waitingApp;
      const loadingUser = yield* proxy.askedNext(userPath, noAnswer);
      const attempt = yield* opening(approve);

      yield* loadingUser.asked;

      const ending = yield* proxy.askedNext(logoutPath, noAnswer);
      const cancelled = yield* Effect.forkScoped(model.cancel);

      yield* ending.asked;
      yield* time.advance("3 seconds");
      yield* Fiber.join(cancelled);
      yield* Fiber.join(attempt);

      expect(Option.isNone(yield* inApp(storedBearer))).toBe(true);
      expect(yield* model.state).toEqual(choosingLogin);
    }).pipe(Effect.scoped)
  );

  it.effect("a session the device cannot store is ended on the server", () =>
    Effect.gen(function* () {
      const server = yield* localServer;
      const offered = yield* Deferred.make<StoredBearer>();

      const storage = SecureStorage.of({
        read: Effect.succeedNone,
        write: (bearer) =>
          Deferred.succeed(offered, bearer).pipe(
            Effect.andThen(Effect.fail(SessionFailure.make({ reason: "Unavailable" })))
          ),
        remove: Effect.void,
      });

      const inApp = yield* localApp(server, Layer.succeed(SecureStorage, storage));
      const failure = yield* runCommand(Login.make({ as: "alice" })).pipe(inApp, Effect.flip);

      expect(failure.reason).toBe("Unavailable");
      expect(yield* userStatus(server, Redacted.value(yield* Deferred.await(offered)))).toBe(401);
    }).pipe(Effect.scoped)
  );

  it.effect("a login that replaces a signup still storing its session keeps its own", () =>
    Effect.gen(function* () {
      const storage = yield* storageSlowToWrite;
      const app = yield* waitingAppWith(storage.layer);
      const { approve, inApp, messages, model, opening, proxy, server } = app;

      yield* model.chooseIntent("signup");
      yield* model.acceptConsent(true);

      const signup = yield* model
        .continueWith("google", {
          sheet: (yield* inApp(Effect.service(ProviderSheets))).as("hugo"),
          apple: (yield* inApp(Effect.service(AppleSignIns))).as("hugo"),
        })
        .pipe(Effect.forkScoped);

      yield* storage.writing;
      yield* model.acknowledgeRecoveryCode;

      const before = proxy.requests(startPath);
      const taps = yield* Effect.all([opening(approve), opening(approve)], { concurrency: 2 });

      yield* Effect.forEach([signup, ...taps], Fiber.join);

      expect(storage.readWhilePending()).toBe(false);
      expect(proxy.requests(startPath) - before).toBe(1);
      expect(messages).toHaveLength(1);

      const bearer = (yield* inApp(storedBearer)).pipe(Option.getOrThrow, Redacted.value);

      expect(yield* userStatus(server, bearer)).toBe(200);
      expect(yield* inApp(runCommand(State.make({})))).toMatchObject({
        session: { user: { id: server.users.alice } },
        authentication: choosingLogin,
      });
    }).pipe(Effect.scoped)
  );

  it.effect("tapping WhatsApp twice starts one pairing and opens WhatsApp once", () =>
    Effect.gen(function* () {
      const { inApp, messages, model, opening, proxy, server } = yield* waitingApp;

      yield* inApp(runCommand(Login.make({ as: "alice" })));

      const ended = Option.getOrThrow(yield* inApp(storedBearer));
      const client = yield* HttpClient.HttpClient;

      yield* client.execute(
        HttpClientRequest.post(new URL("/app/session/logout", server.api)).pipe(
          HttpClientRequest.bearerToken(Redacted.value(ended))
        )
      );

      const before = proxy.requests(startPath);

      const taps = yield* Effect.all([opening(Effect.void), opening(Effect.void)], {
        concurrency: 2,
      });

      expect(proxy.requests(startPath) - before).toBe(1);
      expect(messages).toHaveLength(1);

      yield* model.cancel;
      yield* Effect.forEach(taps, Fiber.join);
    }).pipe(Effect.scoped)
  );
});
