import { BunServices } from "@effect/platform-bun";
import { appProviderPaths, categoryIds } from "@fidy/server/client";
import { expect, it } from "@effect/vitest";
import { Clock, Deferred, Duration, Effect, Fiber, Layer, Option, Redacted, Schema } from "effect";
import type { SensorAnswer } from "@/commands/biometrics.fixture";
import {
  type AppCommand,
  type AppState,
  Continue,
  Login,
  Logout,
  Open,
  RecoveryCodeSaved,
  SensorAnswers,
  State,
  runCommand,
} from "@/commands/catalog";
import {
  AnswerOffer,
  ChangePresence,
  type Presence,
  type RootScreen,
  SetProtection,
  Unlock,
  decidePresence,
  holdCover,
} from "@/features/app-lock/contract";
import {
  AcceptConsent,
  ChooseIntent,
  Choosing,
  RecoveryCode,
  SessionEnded,
  Waiting,
} from "@/features/authentication/contract";
import { OpenCategory, SelectPeriod } from "@/features/dashboard/contract";
import { Ajustes, Inicio, Movimientos } from "@/navigation/routes";
import { nativeHttpClient, newPhone } from "@/runtime";
import { SessionFailure, signedOut } from "@/session/contract";
import { SecureStorage } from "@/session/secure-storage";
import { endOnServer, localApp, storedBearer, userStatus } from "./local-app";
import { LocalServerProcess, localServer } from "./local-server";
import {
  answeredLate,
  heldUntil,
  logoutPath,
  pairingProxy,
  redeemPath,
  unavailable,
  userPath,
} from "./pairing-proxy";

const totalsPath = "/transactions/totals";

const categoriesPath = "/categories";

const stoppedClock = Effect.gen(function* () {
  const live = yield* Clock.Clock;
  const time = { wall: yield* live.currentTimeMillis, awake: yield* live.monotonicTimeNanos };
  const nanos = (): bigint => Duration.toNanosUnsafe(Duration.millis(time.wall));

  const clock: Clock.Clock = {
    currentTimeMillisUnsafe: () => time.wall,
    currentTimeMillis: Effect.sync(() => time.wall),
    currentTimeNanosUnsafe: nanos,
    currentTimeNanos: Effect.sync(nanos),
    monotonicTimeNanosUnsafe: () => time.awake,
    monotonicTimeNanos: Effect.sync(() => time.awake),
    sleep: (duration) => live.sleep(duration),
  };

  return {
    clock,
    setForward: (duration: Duration.Input): void => {
      time.wall += Duration.toMillis(duration);
    },
    setBack: (duration: Duration.Input): void => {
      time.wall -= Duration.toMillis(duration);
    },
    stayAwake: (duration: Duration.Input): void => {
      time.awake += Duration.toNanosUnsafe(duration);
    },
  };
});

type StorageFaults = {
  readable: boolean;
  breaksOnWrite: boolean;
  nextRead: Effect.Effect<void>;
};

const unreliableStorage = Effect.gen(function* () {
  const memory = yield* SecureStorage.makeMemory;
  const storage: StorageFaults = { readable: true, breaksOnWrite: false, nextRead: Effect.void };

  const unreliable = SecureStorage.of({
    ...memory,
    read: Effect.suspend(() => {
      const waits = storage.nextRead;

      storage.nextRead = Effect.void;

      return storage.readable
        ? Effect.andThen(waits, memory.read)
        : Effect.fail(SessionFailure.make({ reason: "Unavailable" }));
    }),
    write: (session) =>
      Effect.tap(memory.write(session), () =>
        Effect.sync(() => {
          if (storage.breaksOnWrite) storage.readable = false;
        })
      ),
  });

  const holdNextRead = Effect.gen(function* () {
    const asked = yield* Deferred.make<void>();
    const answered = yield* Deferred.make<void>();

    storage.nextRead = Deferred.succeed(asked, undefined).pipe(
      Effect.andThen(Deferred.await(answered))
    );

    return { asked: Deferred.await(asked), answers: Deferred.succeed(answered, undefined) };
  });

  return { memory, storage, holdNextRead, layer: Layer.succeed(SecureStorage, unreliable) };
});

const phone = Effect.gen(function* () {
  const server = yield* localServer;
  const proxy = yield* pairingProxy(server.api);
  const { layer, ...stored } = yield* unreliableStorage;
  const time = yield* stoppedClock;
  const kept = Layer.succeedContext(yield* newPhone.pipe(Layer.merge(layer), Layer.build));

  const openApp = Effect.gen(function* () {
    const inApp = yield* localApp({ api: proxy.api, fixtures: server.fixtures }, kept);

    const does = (command: AppCommand): Effect.Effect<AppState, SessionFailure> =>
      runCommand(command).pipe(Effect.provideService(Clock.Clock, time.clock), inApp);

    const becomes = (presence: Presence): Effect.Effect<AppState, SessionFailure> =>
      does(ChangePresence.make({ presence }));

    return {
      does,
      becomes,
      bearer: storedBearer.pipe(inApp, Effect.map(Option.map(Redacted.value))),
      senses: (answer: SensorAnswer): Effect.Effect<AppState, SessionFailure> =>
        does(SensorAnswers.make({ answer })),
      leavesWhile: (passes: () => void): Effect.Effect<AppState, SessionFailure> =>
        becomes("inactive").pipe(
          Effect.andThen(becomes("background")),
          Effect.andThen(Effect.sync(passes)),
          Effect.andThen(becomes("active"))
        ),
    };
  });

  return { server, proxy, ...stored, time, openApp };
});

const protectedPhone = Effect.gen(function* () {
  const owned = yield* phone;
  const app = yield* owned.openApp;

  yield* app.senses("match");
  yield* app.does(Login.make({ as: "alice" }));
  yield* app.does(AnswerOffer.make({ accepted: true }));

  return { ...owned, app };
});

const openingPhone = Effect.gen(function* () {
  const { proxy, time, openApp } = yield* protectedPhone;
  const app = yield* openApp;
  const loaded = yield* Deferred.make<void>();
  const { asked } = yield* proxy.askedNext(userPath, heldUntil(Deferred.await(loaded)));

  yield* app.does(State.make({}));

  const opening = yield* Effect.forkScoped(app.becomes("active"));

  yield* asked;

  return {
    app,
    time,
    finishes: Deferred.succeed(loaded, undefined).pipe(Effect.andThen(Fiber.join(opening))),
  };
});

const coversUnlessInFront = Effect.fnUntraced(function* ({
  becomes,
}: Readonly<{ becomes: (presence: Presence) => Effect.Effect<AppState, SessionFailure> }>) {
  expect((yield* becomes("inactive")).lock.cover).toBe("Away");
  expect((yield* becomes("background")).lock.cover).toBe("Away");
  expect((yield* becomes("active")).lock).toMatchObject({ screen: "None", cover: "None" });
});

it("covers the screen that is leaving until the next one is in view", () => {
  const uncovered: AppState["lock"] = {
    screen: "None",
    kind: "face-id",
    protection: "On",
    cover: "None",
    loggingOut: false,
  };

  const loggedOutFromTheLock = {
    state: uncovered,
    wasOverlaid: true,
    rootInView: Option.some<RootScreen>("app"),
    rootDue: "login",
  } as const;

  const unlockedOnOpening = {
    ...loggedOutFromTheLock,
    rootInView: Option.some<RootScreen>("login"),
    rootDue: "app",
  } as const;

  expect(holdCover(loggedOutFromTheLock).cover).toBe("Away");
  expect(holdCover(unlockedOnOpening).cover).toBe("Opening");
  expect(holdCover({ ...loggedOutFromTheLock, rootInView: Option.some("login") })).toBe(uncovered);
  expect(holdCover({ ...loggedOutFromTheLock, rootInView: Option.none() })).toBe(uncovered);
  expect(holdCover({ ...loggedOutFromTheLock, wasOverlaid: false })).toBe(uncovered);
});

it("counts Fidy as in front on Android only while its activity is the top one", () => {
  expect(decidePresence({ status: "active", isTopActivity: true })).toBe("active");
  expect(decidePresence({ status: "active", isTopActivity: false })).toBe("inactive");
  expect(decidePresence({ status: "background", isTopActivity: false })).toBe("background");
});

it.layer(
  LocalServerProcess.layer.pipe(
    Layer.provideMerge(Layer.merge(BunServices.layer, nativeHttpClient))
  ),
  { excludeTestServices: true }
)("the app lock", (it) => {
  it.effect("asks for the User at once on opening, and the server for nothing until then", () =>
    Effect.gen(function* () {
      const { server, proxy, openApp } = yield* protectedPhone;
      const app = yield* openApp;
      const asked = proxy.allRequests();

      yield* app.senses("mismatch");

      const locked = yield* app.becomes("active");

      expect(locked.lock).toMatchObject({ screen: "Lock", notice: "NotConfirmed" });
      expect(locked.session).toEqual(signedOut);
      expect(proxy.allRequests()).toBe(asked);

      yield* app.senses("match");

      const unlocked = yield* app.does(Unlock.make({}));

      expect(unlocked.lock.screen).toBe("None");
      expect(unlocked.session).toMatchObject({ user: { id: server.users.alice } });
    })
  );

  it.effect("covers the app until the User is loaded after unlocking on opening", () =>
    Effect.gen(function* () {
      const { app, finishes } = yield* openingPhone;

      expect((yield* app.becomes("inactive")).lock.cover).toBe("Away");
      expect((yield* app.becomes("active")).lock).toMatchObject({
        screen: "None",
        cover: "Opening",
      });

      yield* app.becomes("inactive");

      expect((yield* finishes).lock.cover).toBe("Away");
      expect((yield* app.becomes("active")).lock.cover).toBe("None");
    })
  );

  it.effect("stays locked when an unlock from before a minute away finishes later", () =>
    Effect.gen(function* () {
      const { app, time, finishes } = yield* openingPhone;

      yield* app.senses("cancel");

      const back = yield* app.leavesWhile(() => time.setForward("61 seconds"));

      expect(back.lock).toMatchObject({ screen: "Lock", cover: "None" });
      expect((yield* finishes).lock.screen).toBe("Lock");
    })
  );

  it.effect("stays locked when storage answers an unlock from before a minute away", () =>
    Effect.gen(function* () {
      const { storage, holdNextRead, time, app } = yield* protectedPhone;

      yield* app.senses("cancel");
      yield* app.leavesWhile(() => time.setForward("60 seconds"));
      yield* app.senses("match");

      const { asked, answers } = yield* holdNextRead;
      const unlocking = yield* Effect.forkScoped(app.does(Unlock.make({})));

      yield* asked;
      yield* app.becomes("background");
      time.setForward("60 seconds");

      const cancelling = yield* Effect.forkScoped(app.senses("cancel"), { startImmediately: true });

      storage.readable = false;

      const returning = yield* Effect.forkScoped(app.becomes("active"), { startImmediately: true });

      yield* answers;
      yield* Effect.forEach([unlocking, cancelling, returning], Fiber.join);

      expect((yield* app.does(State.make({}))).lock.screen).toBe("Lock");
    })
  );

  it.effect("waits to ask for the User when Fidy is left again while it comes back", () =>
    Effect.gen(function* () {
      const { holdNextRead, time, app } = yield* protectedPhone;

      yield* app.becomes("background");
      time.setForward("60 seconds");

      const { asked, answers } = yield* holdNextRead;
      const returning = yield* Effect.forkScoped(app.becomes("active"));

      yield* asked;
      yield* app.becomes("inactive");
      yield* answers;
      yield* Fiber.join(returning);

      expect((yield* app.does(State.make({}))).lock).toMatchObject({
        screen: "Lock",
        cover: "Away",
      });
      expect((yield* app.becomes("active")).lock.screen).toBe("None");
    })
  );

  it.effect("stays locked without the earlier notice when the next check is cancelled", () =>
    Effect.gen(function* () {
      const { openApp } = yield* protectedPhone;
      const app = yield* openApp;

      yield* app.senses("mismatch");
      yield* app.does(Unlock.make({}));
      yield* app.senses("cancel");

      const cancelled = yield* app.does(Unlock.make({}));

      expect(cancelled.lock.screen).toBe("Lock");
      expect(cancelled.lock.notice).toBeUndefined();
    })
  );

  it.effect("unlocks with the button after the phone dropped its prompt in the background", () =>
    Effect.gen(function* () {
      const { openApp } = yield* protectedPhone;
      const app = yield* openApp;

      yield* app.senses("wait");

      const dropped = yield* Effect.forkScoped(app.becomes("active"), { startImmediately: true });
      const back = yield* app.leavesWhile(() => undefined);

      expect(back.lock).toMatchObject({ screen: "Lock", cover: "None" });

      yield* Fiber.join(dropped);
      yield* app.senses("match");

      expect((yield* app.does(Unlock.make({}))).lock.screen).toBe("None");
    })
  );

  it.effect("stays locked when a prompt that Fidy gave up on is answered later", () =>
    Effect.gen(function* () {
      const { proxy, openApp } = yield* protectedPhone;
      const app = yield* openApp;

      yield* app.senses("wait");
      yield* Effect.forkScoped(app.becomes("active"), { startImmediately: true });
      yield* app.leavesWhile(() => undefined);

      const asked = proxy.allRequests();

      expect((yield* app.senses("match")).lock.screen).toBe("Lock");
      expect((yield* app.does(State.make({}))).lock.screen).toBe("Lock");
      expect(proxy.allRequests()).toBe(asked);
    })
  );

  it.effect("refuses a login while locked and keeps the protected session", () =>
    Effect.gen(function* () {
      const { proxy, app: before, openApp } = yield* protectedPhone;
      const bearer = yield* before.bearer;
      const app = yield* openApp;
      const asked = proxy.allRequests();

      yield* app.does(State.make({}));

      expect((yield* Effect.flip(app.does(Login.make({ as: "bob" })))).reason).toBe(
        "AlreadySignedIn"
      );
      expect(proxy.allRequests()).toBe(asked);
      expect(yield* app.bearer).toEqual(bearer);
      expect((yield* (yield* openApp).does(State.make({}))).lock.screen).toBe("Lock");
    })
  );

  it.effect("refuses a login while the stored session cannot be read and keeps that session", () =>
    Effect.gen(function* () {
      const { proxy, storage, app } = yield* protectedPhone;
      const bearer = yield* app.bearer;
      const asked = proxy.allRequests();

      storage.readable = false;

      expect((yield* Effect.flip(app.does(Login.make({ as: "bob" })))).reason).toBe("Unavailable");
      expect(proxy.allRequests()).toBe(asked);

      storage.readable = true;

      expect(yield* app.bearer).toEqual(bearer);
    })
  );

  it.effect(
    "logs out from the lock without unlocking, and the next login offers unlock again",
    () =>
      Effect.gen(function* () {
        const { server, app: before, openApp } = yield* protectedPhone;
        const bearer = Option.getOrThrow(yield* before.bearer);
        const app = yield* openApp;

        yield* app.senses("mismatch");

        const loggedOut = yield* app.does(Logout.make({}));

        expect(loggedOut.session).toEqual(signedOut);
        expect(loggedOut.lock.screen).toBe("None");
        expect(yield* userStatus(server, bearer)).toBe(401);

        expect((yield* app.does(Login.make({ as: "bob" }))).lock).toMatchObject({
          screen: "Offer",
          protection: "Off",
        });
      })
  );

  it.effect("offers unlock at the login that follows a session the server ended", () =>
    Effect.gen(function* () {
      const { server, app } = yield* protectedPhone;

      yield* endOnServer(server, Option.getOrThrow(yield* app.bearer));

      expect((yield* app.does(SelectPeriod.make({ period: "last-month" }))).session).toEqual(
        signedOut
      );
      expect((yield* app.does(Login.make({ as: "bob" }))).lock).toMatchObject({
        screen: "Offer",
        protection: "Off",
      });
    })
  );

  it.effect("keeps the next login when an earlier logout is answered late", () =>
    Effect.gen(function* () {
      const { server, proxy, app } = yield* protectedPhone;
      const released = yield* Deferred.make<void>();
      const { asked } = yield* proxy.askedNext(logoutPath, heldUntil(Deferred.await(released)));
      const late = yield* Effect.forkScoped(app.does(Logout.make({})));

      yield* asked;
      yield* endOnServer(server, Option.getOrThrow(yield* app.bearer));
      yield* app.does(State.make({}));
      yield* app.does(Login.make({ as: "bob" }));
      yield* Deferred.succeed(released, undefined);
      yield* Fiber.join(late);

      expect((yield* app.does(State.make({}))).session).toMatchObject({
        user: { id: server.users.bob },
      });
    })
  );

  it.effect("stays locked and signed in when the server does not end the session", () =>
    Effect.gen(function* () {
      const { proxy, openApp } = yield* protectedPhone;
      const app = yield* openApp;

      yield* app.does(State.make({}));
      proxy.answerNext(logoutPath, unavailable);

      expect((yield* Effect.flip(app.does(Logout.make({})))).reason).toBe("Unavailable");
      expect((yield* app.does(State.make({}))).lock).toMatchObject({
        screen: "Lock",
        notice: "LogoutFailed",
      });
      expect(Option.isSome(yield* app.bearer)).toBe(true);
    })
  );

  it.effect("does not call it a logout when the bearer to revoke cannot be read", () =>
    Effect.gen(function* () {
      const { storage, proxy, app } = yield* protectedPhone;

      storage.readable = false;

      expect((yield* Effect.flip(app.does(Logout.make({})))).reason).toBe("Unavailable");

      storage.readable = true;

      const kept = yield* app.does(State.make({}));

      expect(kept.lock.notice).toBe("LogoutFailed");
      expect(Option.isSome(yield* app.bearer)).toBe(true);
      expect(proxy.requests(logoutPath)).toBe(0);
    })
  );

  it.effect("says that a logout failed while the User was away, locked or unlocked on return", () =>
    Effect.gen(function* () {
      const { proxy, time, app } = yield* protectedPhone;

      const returnsAfterFailing = Effect.gen(function* () {
        proxy.answerNext(logoutPath, unavailable);
        yield* app.becomes("background");
        yield* Effect.flip(app.does(Logout.make({})));
        time.setForward("61 seconds");

        return (yield* app.becomes("active")).lock;
      });

      yield* app.senses("cancel");

      expect(yield* returnsAfterFailing).toMatchObject({ screen: "Lock", notice: "LogoutFailed" });

      yield* app.senses("match");

      expect(yield* returnsAfterFailing).toMatchObject({ screen: "None", notice: "LogoutFailed" });
    })
  );

  it.effect("keeps a failed logout through other screens until Ajustes shows it", () =>
    Effect.gen(function* () {
      const { proxy, app } = yield* protectedPhone;

      proxy.answerNext(logoutPath, unavailable);
      yield* Effect.flip(app.does(Logout.make({})));
      yield* app.does(Open.make({ route: Movimientos.make({}) }));
      yield* app.leavesWhile(() => undefined);

      const settings = yield* app.does(Open.make({ route: Ajustes.make({}) }));

      expect(settings.lock.notice).toBe("LogoutFailed");
    })
  );

  it.effect("keeps a logout that failed while Ajustes was covered", () =>
    Effect.gen(function* () {
      const { proxy, app } = yield* protectedPhone;

      yield* app.does(Open.make({ route: Ajustes.make({}) }));
      proxy.answerNext(logoutPath, unavailable);
      yield* app.becomes("inactive");
      yield* Effect.flip(app.does(Logout.make({})));

      expect((yield* app.becomes("background")).lock.notice).toBeUndefined();
      expect((yield* app.becomes("active")).lock.notice).toBe("LogoutFailed");
    })
  );

  it.effect(
    "forgets a failed logout once the User leaves Fidy, changes the setting or closes Ajustes",
    () =>
      Effect.gen(function* () {
        const { proxy, time, app } = yield* protectedPhone;

        const failsToLogOut = Effect.gen(function* () {
          yield* app.does(Open.make({ route: Ajustes.make({}) }));
          proxy.answerNext(logoutPath, unavailable);
          yield* Effect.flip(app.does(Logout.make({})));

          expect((yield* app.does(State.make({}))).lock.notice).toBe("LogoutFailed");
        });

        yield* failsToLogOut;

        const back = yield* app.leavesWhile(() => time.setForward("60 seconds"));

        expect(back.lock.screen).toBe("None");
        expect(back.lock.notice).toBeUndefined();

        yield* failsToLogOut;

        const changed = yield* app.does(SetProtection.make({ enabled: false }));

        expect(changed.lock.notice).toBeUndefined();

        yield* failsToLogOut;

        const closed = yield* app.does(Open.make({ route: Inicio.make({}) }));

        expect(closed.lock.notice).toBeUndefined();

        yield* failsToLogOut;

        const elsewhere = yield* app.does(
          OpenCategory.make({ category: categoryIds.restaurantes })
        );

        expect(elsewhere.lock.notice).toBeUndefined();
      })
  );

  it.effect("does not say that the session ended when the User is logging out", () =>
    Effect.gen(function* () {
      const { proxy, app } = yield* protectedPhone;
      const revoked = yield* Deferred.make<void>();
      const released = yield* Deferred.make<void>();

      proxy.answerNext(logoutPath, answeredLate({ processed: revoked, released }));

      const leaving = yield* Effect.forkScoped(app.does(Logout.make({})));

      yield* Deferred.await(revoked);

      const during = yield* app.does(SelectPeriod.make({ period: "last-month" }));

      expect(during.session).toEqual(signedOut);

      yield* Deferred.succeed(released, undefined);

      expect((yield* Fiber.join(leaving)).authentication).toEqual(
        Choosing.make({ intent: "login" })
      );
    })
  );

  it.effect("logs out once when Cerrar sesión is tapped again while it waits", () =>
    Effect.gen(function* () {
      const { proxy, app } = yield* protectedPhone;
      const released = yield* Deferred.make<void>();
      const { asked } = yield* proxy.askedNext(logoutPath, heldUntil(Deferred.await(released)));
      const first = yield* Effect.forkScoped(app.does(Logout.make({})));

      yield* asked;

      expect((yield* app.does(Logout.make({}))).lock.loggingOut).toBe(true);

      yield* Deferred.succeed(released, undefined);

      const left = yield* Fiber.join(first);

      expect(left.session).toEqual(signedOut);
      expect(left.lock.loggingOut).toBe(false);
      expect(proxy.requests(logoutPath)).toBe(1);
    })
  );

  it.effect("locks after a minute away and keeps the bearer unused until unlocked", () =>
    Effect.gen(function* () {
      const { proxy, time, app } = yield* protectedPhone;

      yield* app.senses("cancel");

      const almost = yield* app.leavesWhile(() => time.setForward("59 seconds"));

      expect(almost.lock.screen).toBe("None");

      const back = yield* app.leavesWhile(() => time.setForward("60 seconds"));

      expect(back.lock).toMatchObject({ screen: "Lock", cover: "None" });

      const asked = proxy.requests(totalsPath);

      yield* app.does(SelectPeriod.make({ period: "last-month" }));

      expect(proxy.requests(totalsPath)).toBe(asked);

      yield* app.senses("match");

      expect((yield* app.does(Unlock.make({}))).lock.screen).toBe("None");

      yield* app.does(SelectPeriod.make({ period: "last-month" }));

      expect(proxy.requests(totalsPath)).toBeGreaterThan(asked);
    })
  );

  it.effect("locks after a minute in the app switcher, but not behind the phone's prompt", () =>
    Effect.gen(function* () {
      const { time, app } = yield* protectedPhone;

      yield* app.senses("wait");

      const turningOff = yield* Effect.forkScoped(
        app.does(SetProtection.make({ enabled: false })),
        { startImmediately: true }
      );

      yield* app.becomes("inactive");
      time.setForward("60 seconds");
      yield* app.senses("cancel");
      yield* Fiber.join(turningOff);

      expect((yield* app.becomes("active")).lock.screen).toBe("None");

      yield* app.becomes("inactive");
      time.setForward("60 seconds");

      expect((yield* app.becomes("active")).lock.screen).toBe("Lock");
    })
  );

  it.effect("counts the minute from when the phone's prompt closes, unless Fidy is in front", () =>
    Effect.gen(function* () {
      const { time, openApp } = yield* protectedPhone;
      const app = yield* openApp;

      const awayOnceClosed = Effect.fnUntraced(function* (asks: AppCommand, answer: SensorAnswer) {
        yield* app.senses("wait");

        const asking = yield* Effect.forkScoped(app.does(asks), { startImmediately: true });

        yield* app.becomes("inactive");
        yield* app.senses(answer);
        yield* Fiber.join(asking);
        yield* app.senses("cancel");
        time.setForward("60 seconds");

        return (yield* app.becomes("active")).lock.screen;
      });

      expect(yield* awayOnceClosed(Unlock.make({}), "match")).toBe("Lock");

      yield* app.senses("match");
      yield* app.does(Unlock.make({}));

      expect(yield* awayOnceClosed(SetProtection.make({ enabled: false }), "cancel")).toBe("Lock");

      yield* app.senses("match");
      yield* app.does(Unlock.make({}));
      yield* app.senses("cancel");
      yield* app.does(SetProtection.make({ enabled: false }));
      time.setForward("60 seconds");

      expect((yield* app.does(State.make({}))).lock.screen).toBe("None");
    })
  );

  it.effect("asks the phone once when the User taps again while it answers", () =>
    Effect.gen(function* () {
      const { app } = yield* protectedPhone;
      const turnsOff = app.does(SetProtection.make({ enabled: false }));

      yield* app.senses("wait");

      const first = yield* Effect.forkScoped(turnsOff, { startImmediately: true });

      expect((yield* turnsOff).lock.protection).toBe("On");

      yield* app.senses("match");

      expect((yield* Fiber.join(first)).lock.protection).toBe("Off");
    })
  );

  it.effect("asks for the User at once when it locks after a minute away", () =>
    Effect.gen(function* () {
      const { time, app } = yield* protectedPhone;

      yield* app.senses("mismatch");

      const back = yield* app.leavesWhile(() => time.setForward("60 seconds"));

      expect(back.lock).toMatchObject({ screen: "Lock", notice: "NotConfirmed" });

      yield* app.senses("match");

      expect((yield* app.leavesWhile(() => time.setForward("60 seconds"))).lock.screen).toBe(
        "None"
      );
    })
  );

  it.effect("locks after a minute awake although the phone's clock barely moved", () =>
    Effect.gen(function* () {
      const { time, app } = yield* protectedPhone;

      yield* app.senses("cancel");

      const back = yield* app.leavesWhile(() => {
        time.stayAwake("5 minutes");
        time.setForward("5 seconds");
      });

      expect(back.lock.screen).toBe("Lock");
    })
  );

  it.effect("locks at once when the phone's clock was set back", () =>
    Effect.gen(function* () {
      const { time, app } = yield* protectedPhone;

      yield* app.senses("cancel");

      expect((yield* app.leavesWhile(() => time.setBack("1 second"))).lock.screen).toBe("Lock");
    })
  );

  it.effect("locks after a minute away even when secure storage stopped answering before", () =>
    Effect.gen(function* () {
      const { storage, time, app } = yield* protectedPhone;

      yield* app.senses("cancel");
      storage.readable = false;
      yield* app.leavesWhile(() => time.setForward("5 seconds"));

      const back = yield* app.leavesWhile(() => time.setForward("60 seconds"));

      expect(back.lock).toMatchObject({ screen: "Lock", protection: "On" });
    })
  );

  it.effect(
    "locks after a minute away when storage stopped answering as unlock was turned on",
    () =>
      Effect.gen(function* () {
        const { storage, time, openApp } = yield* phone;
        const app = yield* openApp;

        yield* app.senses("match");
        yield* app.does(Login.make({ as: "alice" }));

        storage.breaksOnWrite = true;

        expect((yield* app.does(AnswerOffer.make({ accepted: true }))).lock.protection).toBe("On");

        yield* app.senses("cancel");

        expect((yield* app.leavesWhile(() => time.setForward("60 seconds"))).lock.screen).toBe(
          "Lock"
        );
      })
  );

  it.effect("locks after a minute away even when the phone lost the stored session before", () =>
    Effect.gen(function* () {
      const { memory, time, app } = yield* protectedPhone;

      yield* app.senses("cancel");
      yield* memory.remove;
      yield* app.leavesWhile(() => time.setForward("5 seconds"));

      const back = yield* app.leavesWhile(() => time.setForward("60 seconds"));

      expect(back.lock).toMatchObject({ screen: "Lock", protection: "On" });
    })
  );

  it.effect("stays locked when the stored session cannot be read after the check", () =>
    Effect.gen(function* () {
      const { proxy, storage, time, openApp } = yield* protectedPhone;
      const app = yield* openApp;

      yield* app.senses("cancel");
      yield* app.becomes("active");
      yield* app.senses("match");

      const asked = proxy.allRequests();

      storage.readable = false;

      expect((yield* app.does(Unlock.make({}))).lock).toMatchObject({
        screen: "Lock",
        notice: "NotConfirmed",
        cover: "None",
      });

      storage.readable = true;

      expect((yield* app.leavesWhile(() => time.setForward("1 second"))).lock.screen).toBe("Lock");
      expect(proxy.allRequests()).toBe(asked);
      expect((yield* app.does(Unlock.make({}))).session._tag).toBe("SignedIn");
    })
  );

  it.effect("ends at unlock a session that the phone lost, and says so", () =>
    Effect.gen(function* () {
      const { memory, time, app } = yield* protectedPhone;

      yield* app.senses("cancel");
      yield* app.leavesWhile(() => time.setForward("60 seconds"));
      yield* memory.remove;
      yield* app.senses("match");

      const unlocked = yield* app.does(Unlock.make({}));

      expect(unlocked.session).toEqual(signedOut);
      expect(unlocked.authentication).toEqual(
        Choosing.make({ intent: "login", notice: SessionEnded.make({}) })
      );
      expect(unlocked.lock).toMatchObject({ screen: "None", protection: "Off" });
    })
  );

  it.effect("locks when unlock is stored only after a minute away", () =>
    Effect.gen(function* () {
      const { holdNextRead, time, openApp } = yield* phone;
      const app = yield* openApp;

      yield* app.senses("match");
      yield* app.does(Login.make({ as: "alice" }));

      const { asked, answers } = yield* holdNextRead;
      const refreshing = yield* Effect.forkScoped(app.does(State.make({})));

      yield* asked;

      const accepting = yield* Effect.forkScoped(app.does(AnswerOffer.make({ accepted: true })), {
        startImmediately: true,
      });

      yield* app.becomes("background");
      time.setForward("60 seconds");

      const cancelling = yield* Effect.forkScoped(app.senses("cancel"), { startImmediately: true });
      const returning = yield* Effect.forkScoped(app.becomes("active"), { startImmediately: true });

      yield* answers;
      yield* Effect.forEach([refreshing, accepting, cancelling, returning], Fiber.join);

      expect((yield* app.does(State.make({}))).lock).toMatchObject({
        screen: "Lock",
        protection: "On",
      });
    })
  );

  it.effect("keeps the bearer unused after a minute away even before Fidy is in front", () =>
    Effect.gen(function* () {
      const { proxy, time, app } = yield* protectedPhone;
      const answered = yield* Deferred.make<void>();

      const { asked } = yield* proxy.askedNext(categoriesPath, heldUntil(Deferred.await(answered)));

      const loading = yield* Effect.forkScoped(
        app.does(SelectPeriod.make({ period: "last-month" }))
      );

      yield* asked;
      yield* app.becomes("background");
      time.setForward("60 seconds");

      const requests = proxy.allRequests();

      yield* Deferred.succeed(answered, undefined);
      yield* Fiber.join(loading);

      expect((yield* app.does(State.make({}))).lock.screen).toBe("Lock");
      expect(proxy.allRequests()).toBe(requests);
    })
  );

  it.effect("covers the app whenever it is not in front, with unlock on or off", () =>
    Effect.gen(function* () {
      const app = yield* (yield* phone).openApp;

      yield* app.does(Login.make({ as: "alice" }));

      yield* coversUnlessInFront(app);
      yield* coversUnlessInFront((yield* protectedPhone).app);
    })
  );

  it.effect("never locks with unlock off, however long the User is away", () =>
    Effect.gen(function* () {
      const { time, openApp } = yield* phone;
      const app = yield* openApp;

      yield* app.senses("match");
      yield* app.does(Login.make({ as: "alice" }));
      yield* app.does(AnswerOffer.make({ accepted: false }));
      yield* app.senses("cancel");

      const back = yield* app.leavesWhile(() => time.setForward("2 hours"));

      expect(back.lock).toMatchObject({ screen: "None", cover: "None" });
    })
  );

  it.effect("keeps the app covered when a logout finishes while it is not in front", () =>
    Effect.gen(function* () {
      const { app } = yield* protectedPhone;

      yield* app.becomes("inactive");

      expect((yield* app.does(Logout.make({}))).lock.cover).toBe("Away");
    })
  );

  it.effect("covers Inicio after the User is confirmed until the phone's prompt is gone", () =>
    Effect.gen(function* () {
      const { openApp } = yield* phone;
      const app = yield* openApp;

      yield* app.senses("wait");
      yield* app.does(Login.make({ as: "alice" }));

      const accepting = yield* Effect.forkScoped(app.does(AnswerOffer.make({ accepted: true })), {
        startImmediately: true,
      });

      expect((yield* app.becomes("inactive")).lock).toMatchObject({
        screen: "Offer",
        cover: "None",
      });

      yield* app.senses("match");
      yield* Fiber.join(accepting);

      expect((yield* app.does(State.make({}))).lock.cover).toBe("Away");
      expect((yield* app.becomes("active")).lock).toMatchObject({ screen: "None", cover: "None" });

      const reopened = yield* openApp;

      yield* reopened.senses("wait");

      const unlocking = yield* Effect.forkScoped(reopened.becomes("active"), {
        startImmediately: true,
      });

      yield* reopened.becomes("inactive");
      yield* reopened.senses("match");
      yield* Fiber.join(unlocking);

      expect((yield* reopened.does(State.make({}))).lock).toMatchObject({
        screen: "None",
        cover: "Away",
      });
      expect((yield* reopened.becomes("active")).lock.cover).toBe("None");
    })
  );

  it.effect("shows a login behind the provider's sheet until it signs in", () =>
    Effect.gen(function* () {
      const { proxy, openApp } = yield* phone;
      const app = yield* openApp;
      const answered = yield* Deferred.make<void>();

      const { asked } = yield* proxy.askedNext(
        appProviderPaths.google.authorize,
        heldUntil(Deferred.await(answered))
      );

      const login = yield* Effect.forkScoped(
        app.does(Continue.make({ provider: "google", as: "alice" }))
      );

      yield* asked;

      const behind = yield* app.becomes("inactive");

      expect(Schema.is(Waiting)(behind.authentication)).toBe(true);
      expect(behind.lock.cover).toBe("None");
      expect((yield* app.becomes("background")).lock.cover).toBe("Away");
      expect((yield* app.becomes("inactive")).lock.cover).toBe("None");

      yield* Deferred.succeed(answered, undefined);

      expect((yield* Fiber.join(login)).lock.cover).toBe("Away");
    })
  );

  it.effect("covers a login that is still finishing once the provider's sheet closed", () =>
    Effect.gen(function* () {
      const { proxy, openApp } = yield* phone;
      const app = yield* openApp;
      const approved = yield* Deferred.make<void>();
      const { asked } = yield* proxy.askedNext(redeemPath, heldUntil(Deferred.await(approved)));

      const login = yield* Effect.forkScoped(
        app.does(Continue.make({ provider: "google", as: "alice" }))
      );

      yield* asked;

      expect((yield* app.becomes("active")).lock.cover).toBe("None");
      expect((yield* app.becomes("inactive")).lock.cover).toBe("Away");

      yield* Deferred.succeed(approved, undefined);
      yield* Fiber.join(login);
    })
  );

  it.effect("shows the lock behind the phone's prompt and covers it only in the background", () =>
    Effect.gen(function* () {
      const { openApp } = yield* protectedPhone;
      const app = yield* openApp;

      yield* app.senses("wait");
      yield* Effect.forkScoped(app.does(Unlock.make({})), { startImmediately: true });

      expect((yield* app.becomes("inactive")).lock).toMatchObject({
        screen: "Lock",
        cover: "None",
      });
      expect((yield* app.becomes("background")).lock.cover).toBe("Away");
    })
  );

  it.effect("offers unlock after a signup only once the recovery code is saved", () =>
    Effect.gen(function* () {
      const { openApp } = yield* phone;
      const app = yield* openApp;

      yield* app.senses("match");
      yield* app.does(ChooseIntent.make({ intent: "signup" }));
      yield* app.does(AcceptConsent.make({ accepted: true }));

      const signedUp = yield* app.does(Continue.make({ provider: "google", as: "new" }));

      expect(Schema.is(RecoveryCode)(signedUp.authentication)).toBe(true);
      expect(signedUp.lock.screen).toBe("None");
      expect((yield* app.does(RecoveryCodeSaved.make({}))).lock.screen).toBe("Offer");
    })
  );

  it.effect("does not offer unlock again on this phone after Ahora no", () =>
    Effect.gen(function* () {
      const { openApp } = yield* phone;
      const app = yield* openApp;

      yield* app.senses("match");

      expect((yield* app.does(Login.make({ as: "alice" }))).lock.screen).toBe("Offer");
      expect((yield* app.does(AnswerOffer.make({ accepted: false }))).lock).toMatchObject({
        screen: "None",
        protection: "Off",
      });
      expect((yield* app.does(SetProtection.make({ enabled: true }))).lock).toMatchObject({
        screen: "None",
        protection: "On",
      });

      const reopened = yield* openApp;

      expect((yield* reopened.does(State.make({}))).lock.screen).toBe("Lock");

      yield* reopened.does(Logout.make({}));

      expect((yield* reopened.does(Login.make({ as: "bob" }))).lock).toMatchObject({
        screen: "None",
        protection: "Off",
      });
    })
  );

  it.effect("ignores the phone's answer after Ahora no and after leaving Ajustes", () =>
    Effect.gen(function* () {
      const { openApp } = yield* phone;
      const app = yield* openApp;

      const answersAfter = Effect.fnUntraced(function* (asks: AppCommand, leaves: AppCommand) {
        yield* app.senses("wait");

        const asking = yield* Effect.forkScoped(app.does(asks), { startImmediately: true });

        yield* app.does(leaves);
        yield* app.senses("match");
        yield* Fiber.join(asking);

        return (yield* app.does(State.make({}))).lock;
      });

      yield* app.senses("wait");
      yield* app.does(Login.make({ as: "alice" }));

      expect(
        yield* answersAfter(
          AnswerOffer.make({ accepted: true }),
          AnswerOffer.make({ accepted: false })
        )
      ).toMatchObject({ screen: "None", protection: "Off" });

      yield* app.does(Open.make({ route: Ajustes.make({}) }));

      expect(
        yield* answersAfter(
          SetProtection.make({ enabled: true }),
          Open.make({ route: Inicio.make({}) })
        )
      ).toMatchObject({ screen: "None", protection: "Off" });
    })
  );

  it.effect("keeps offering unlock when turning it on is cancelled or refused", () =>
    Effect.gen(function* () {
      const { openApp } = yield* phone;
      const app = yield* openApp;

      yield* app.senses("mismatch");
      yield* app.does(Login.make({ as: "alice" }));

      const refused = yield* app.does(AnswerOffer.make({ accepted: true }));

      expect(refused.lock).toMatchObject({
        screen: "Offer",
        protection: "Off",
        notice: "NotConfirmed",
      });

      yield* app.senses("cancel");

      const cancelled = yield* app.does(AnswerOffer.make({ accepted: true }));

      expect(cancelled.lock).toMatchObject({ screen: "Offer", protection: "Off" });
      expect(cancelled.lock.notice).toBeUndefined();
    })
  );

  it.effect("takes the refusal away with the offer when biometrics stop being available", () =>
    Effect.gen(function* () {
      const app = yield* (yield* phone).openApp;

      yield* app.senses("mismatch");
      yield* app.does(Login.make({ as: "alice" }));
      yield* app.does(AnswerOffer.make({ accepted: true }));

      const without = yield* app.senses("unenrolled");

      expect(without.lock).toMatchObject({ screen: "None", protection: "Unavailable" });
      expect(without.lock.notice).toBeUndefined();
    })
  );

  it.effect(
    "offers nothing without an enrolled sensor and only the setting once there is one",
    () =>
      Effect.gen(function* () {
        const { openApp } = yield* phone;
        const app = yield* openApp;

        expect((yield* app.does(Login.make({ as: "alice" }))).lock).toMatchObject({
          screen: "None",
          protection: "Unavailable",
        });
        expect((yield* app.senses("match")).lock).toMatchObject({
          screen: "None",
          protection: "Off",
        });
      })
  );

  it.effect(
    "turns unlock off only when the User is confirmed, and offers it at the next login",
    () =>
      Effect.gen(function* () {
        const { openApp, app } = yield* protectedPhone;

        yield* app.senses("mismatch");

        const refused = yield* app.does(SetProtection.make({ enabled: false }));

        expect(refused.lock).toMatchObject({ screen: "None", protection: "On" });
        expect(refused.lock.notice).toBeUndefined();

        yield* app.senses("match");

        expect((yield* app.does(SetProtection.make({ enabled: false }))).lock).toMatchObject({
          screen: "None",
          protection: "Off",
        });

        const reopened = yield* openApp;

        expect((yield* reopened.does(State.make({}))).lock.screen).toBe("None");

        yield* reopened.does(Logout.make({}));

        expect((yield* reopened.does(Login.make({ as: "bob" }))).lock.screen).toBe("Offer");
      })
  );
});
