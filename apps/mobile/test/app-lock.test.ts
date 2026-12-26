import { BunServices } from "@effect/platform-bun";
import { appProviderPaths, categoryIds } from "@fidy/server/client";
import { expect, it } from "@effect/vitest";
import { Clock, Deferred, Duration, Effect, Fiber, Layer, Option, Redacted, Schema } from "effect";
import { HttpClient } from "effect/http";
import type { SensorAnswer } from "@/commands/biometrics.fixture";
import { postToFixture } from "@/commands/login-approval.fixture";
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
  SetProtection,
  Unlock,
  decidePresence,
} from "@/features/app-lock/contract";
import {
  AcceptConsent,
  ChooseIntent,
  Choosing,
  RecoveryCode,
  SessionEnded,
  Unavailable,
  Waiting,
} from "@/features/authentication/contract";
import { signedInAtom } from "@/features/authentication/model";
import {
  DashboardFailed,
  FeedFailed,
  FocusBar,
  RefreshDashboard,
  SelectPeriod,
} from "@/features/dashboard/contract";
import { EditDraft, OpenDetail, RecordDraft } from "@/features/quick-record/contract";
import { Ajustes, Inicio, Registrar } from "@/navigation/routes";
import { nativeHttpClient, newPhone } from "@/runtime";
import { SessionFailure, UserUnavailable, signedOut } from "@/session/contract";
import { WebSessionOwner } from "@/session/owner";
import { SecureStorage } from "@/session/secure-storage";
import { requestDeadline } from "@/transport/http";
import {
  type Observed,
  endOnServer,
  localApp,
  observedOnce,
  storedBearer,
  userStatus,
} from "./local-app";
import { LocalServerProcess, localServer } from "./local-server";
import {
  answeredLate,
  heldUntil,
  logoutPath,
  noAnswer,
  pairingProxy,
  redeemPath,
  unavailable,
  userPath,
} from "./pairing-proxy";

const totalsPath = "/transactions/totals";

const historyPath = "/transactions";

const categoriesPath = "/categories";

const stoppedClock = Effect.gen(function* () {
  const live = yield* Clock.Clock;
  const time = { wall: yield* live.currentTimeMillis, awake: yield* live.monotonicTimeNanos };
  const nanos = (): bigint => Duration.toNanosUnsafe(Duration.millis(time.wall));
  const deadline = Duration.fromInputUnsafe(requestDeadline);
  const requests = { nextDeadline: live.sleep(deadline) };

  const clock: Clock.Clock = {
    currentTimeMillisUnsafe: () => time.wall,
    currentTimeMillis: Effect.sync(() => time.wall),
    currentTimeNanosUnsafe: nanos,
    currentTimeNanos: Effect.sync(nanos),
    monotonicTimeNanosUnsafe: () => time.awake,
    monotonicTimeNanos: Effect.sync(() => time.awake),
    sleep: (duration) =>
      Effect.suspend(() => {
        if (!Duration.equals(duration, deadline)) return live.sleep(duration);

        const reached = requests.nextDeadline;

        requests.nextDeadline = live.sleep(deadline);

        return reached;
      }),
  };

  return {
    clock,
    setNextDeadline: (reached: Effect.Effect<void>): void => {
      requests.nextDeadline = reached;
    },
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
  nextRead: Effect.Effect<void>;
};

const unreliableStorage = Effect.gen(function* () {
  const memory = yield* SecureStorage.makeMemory;
  const storage: StorageFaults = { readable: true, nextRead: Effect.void };

  const unreliable = SecureStorage.of({
    ...memory,
    read: Effect.suspend(() => {
      const waits = storage.nextRead;

      storage.nextRead = Effect.void;

      return storage.readable
        ? Effect.andThen(waits, memory.read)
        : Effect.fail(SessionFailure.make({ reason: "Unavailable" }));
    }),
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
      until: (reached: (state: Observed) => boolean): Effect.Effect<Observed> =>
        inApp(observedOnce(reached)),
      showsTabs: WebSessionOwner.pipe(
        Effect.service,
        Effect.flatMap((owner) => owner.registry),
        Effect.map((registry) => registry.get(signedInAtom)),
        inApp
      ),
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

const unprotectedPhone = Effect.gen(function* () {
  const owned = yield* phone;
  const app = yield* owned.openApp;

  yield* app.does(Login.make({ as: "alice" }));

  return { ...owned, app };
});

const inicioWithoutUser = {
  session: UserUnavailable.make({}),
  lock: { screen: "App", covered: false },
  route: Inicio.make({}),
  dashboard: DashboardFailed.make({ period: "this-month" }),
  feed: FeedFailed.make({}),
};

const openingPhone = Effect.gen(function* () {
  const { proxy, time, holdNextRead, openApp } = yield* protectedPhone;
  const app = yield* openApp;
  const loaded = yield* Deferred.make<void>();
  const { asked } = yield* proxy.askedNext(userPath, heldUntil(Deferred.await(loaded)));

  yield* app.does(State.make({}));

  const opening = yield* Effect.forkScoped(app.becomes("active"));

  yield* asked;

  return {
    app,
    time,
    holdNextRead,
    finishes: Deferred.succeed(loaded, undefined).pipe(Effect.andThen(Fiber.join(opening))),
  };
});

const coversUnlessInFront = Effect.fnUntraced(function* ({
  becomes,
}: Readonly<{ becomes: (presence: Presence) => Effect.Effect<AppState, SessionFailure> }>) {
  expect((yield* becomes("inactive")).lock.covered).toBe(true);
  expect((yield* becomes("background")).lock.covered).toBe(true);
  expect((yield* becomes("active")).lock).toMatchObject({ screen: "App", covered: false });
});

it("counts an active Fidy as inactive when Android reports another activity in front", () => {
  expect(decidePresence({ status: "active", isActivityInFront: true })).toBe("active");
  expect(decidePresence({ status: "active", isActivityInFront: false })).toBe("inactive");
  expect(decidePresence({ status: "background", isActivityInFront: false })).toBe("background");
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

      expect(unlocked.lock.screen).toBe("App");
      expect(unlocked.session).toMatchObject({ user: { id: server.users.alice } });
    })
  );

  it.effect("waits for the User before sending a recording left pending", () =>
    Effect.gen(function* () {
      const { proxy, app, openApp } = yield* protectedPhone;
      const { asked } = yield* proxy.askedNext(historyPath, noAnswer);

      yield* app.does(EditDraft.make({ changes: { amount: "8000" } }));
      yield* app.does(RecordDraft.make({}));
      yield* asked;

      const reopened = yield* openApp;

      yield* reopened.senses("mismatch");
      const before = proxy.allRequests();
      const locked = yield* reopened.becomes("active");

      expect(locked.lock.screen).toBe("Lock");
      expect(locked.quickRecord.pending).toEqual([]);
      expect(proxy.allRequests()).toBe(before);

      yield* reopened.senses("match");
      yield* reopened.does(Unlock.make({}));

      const sent = yield* reopened.until(({ feed }) => "rows" in feed && feed.rows.length === 1);

      expect(sent.quickRecord.pending).toEqual([]);
    })
  );

  it.effect("sends on coming back a recording that the phone kept it from sending", () =>
    Effect.gen(function* () {
      const { app, storage } = yield* unprotectedPhone;

      yield* app.does(EditDraft.make({ changes: { amount: "8000" } }));
      storage.readable = false;

      const waiting = yield* app.does(RecordDraft.make({}));

      expect(waiting.quickRecord.pending).toMatchObject([{ status: "Sending" }]);

      storage.readable = true;
      yield* app.becomes("active");

      const sent = yield* app.until(({ feed }) => "rows" in feed && feed.rows.length === 1);

      expect(sent.quickRecord.pending).toEqual([]);
    })
  );

  it.effect("keeps the opening screen until the User is loaded after unlocking on opening", () =>
    Effect.gen(function* () {
      const { app, finishes } = yield* openingPhone;

      expect((yield* app.becomes("inactive")).lock.covered).toBe(true);
      expect((yield* app.becomes("active")).lock).toMatchObject({
        screen: "Opening",
        covered: false,
      });

      yield* app.becomes("inactive");

      expect((yield* finishes).lock.covered).toBe(true);
      expect((yield* app.becomes("active")).lock.covered).toBe(false);
    })
  );

  it.effect("keeps the opening screen until Inicio has its data", () =>
    Effect.gen(function* () {
      const { proxy, openApp } = yield* protectedPhone;
      const app = yield* openApp;
      const answered = yield* Deferred.make<void>();
      const { asked } = yield* proxy.askedNext(totalsPath, heldUntil(Deferred.await(answered)));
      const opening = yield* Effect.forkScoped(app.becomes("active"));

      yield* asked;

      expect((yield* app.does(State.make({}))).lock.screen).toBe("Opening");

      yield* Deferred.succeed(answered, undefined);

      const opened = yield* Fiber.join(opening);

      expect(opened.lock.screen).toBe("App");
      expect(opened.dashboard._tag).toBe("Ready");
      expect(opened.feed._tag).toBe("Ready");
    })
  );

  it.effect("keeps asking when an unlock from before five minutes away finishes meanwhile", () =>
    Effect.gen(function* () {
      const { app, time, holdNextRead, finishes } = yield* openingPhone;

      yield* app.becomes("background");
      time.setForward("5 minutes");

      const { asked, answers } = yield* holdNextRead;
      const returning = yield* Effect.forkScoped(app.becomes("active"));

      yield* asked;
      yield* finishes;

      expect((yield* app.does(Open.make({ route: Inicio.make({}) }))).lock).toMatchObject({
        screen: "Lock",
        asking: true,
      });

      yield* answers;

      const opened = yield* Fiber.join(returning);

      expect(opened.lock.screen).toBe("App");
      expect(opened.dashboard._tag).toBe("Ready");
    })
  );

  it.effect("waits for Inicio's data again when the User left while it loaded", () =>
    Effect.gen(function* () {
      const { proxy, time, openApp } = yield* protectedPhone;
      const app = yield* openApp;
      const answered = yield* Deferred.make<void>();
      const held = heldUntil(Deferred.await(answered));
      const totals = yield* proxy.askedNext(totalsPath, held);

      yield* Effect.forkScoped(app.becomes("active"));
      yield* totals.asked;

      yield* app.becomes("background");
      time.setForward("5 minutes");

      const user = yield* proxy.askedNext(userPath, held);
      const returning = yield* Effect.forkScoped(app.becomes("active"));

      yield* user.asked;

      const waiting = yield* app.does(Open.make({ route: Inicio.make({}) }));

      expect(waiting.lock.screen).toBe("Opening");

      yield* Deferred.succeed(answered, undefined);

      const opened = yield* Fiber.join(returning);

      expect(opened.lock.screen).toBe("App");
      expect(opened.dashboard._tag).toBe("Ready");
    })
  );

  it.effect("opens Inicio at once with the summary it had while another period loads", () =>
    Effect.gen(function* () {
      const { proxy, time, app } = yield* protectedPhone;
      const answered = yield* Deferred.make<void>();
      const { asked } = yield* proxy.askedNext(totalsPath, heldUntil(Deferred.await(answered)));

      const loading = yield* Effect.forkScoped(
        app.does(SelectPeriod.make({ period: "last-month" }))
      );

      yield* asked;

      const back = yield* app.leavesWhile(() => time.setForward("5 minutes"));

      expect(back.lock.screen).toBe("App");
      expect(back.dashboard._tag).toBe("Loading");

      yield* Deferred.succeed(answered, undefined);
      yield* Fiber.join(loading);
    })
  );

  it.effect("keeps Inicio unmounted behind the closing prompt when the User tapped twice", () =>
    Effect.gen(function* () {
      const { time, openApp } = yield* phone;
      const app = yield* openApp;

      const passesAfterTwoTaps = Effect.fnUntraced(function* (tap: AppCommand) {
        const taps = app.does(tap).pipe(Effect.forkScoped({ startImmediately: true }));
        const first = yield* taps;
        const second = yield* taps;

        yield* app.becomes("inactive");
        yield* app.senses("match");
        yield* Fiber.join(first);
        yield* Fiber.join(second);

        expect((yield* app.does(State.make({}))).lock).toMatchObject({
          screen: "Opening",
          covered: false,
        });
        expect((yield* app.becomes("active")).lock.screen).toBe("App");
      });

      yield* app.senses("wait");
      yield* app.does(Login.make({ as: "alice" }));
      yield* passesAfterTwoTaps(AnswerOffer.make({ accepted: true }));
      yield* app.senses("cancel");
      yield* app.leavesWhile(() => time.setForward("5 minutes"));
      yield* app.senses("wait");
      yield* passesAfterTwoTaps(Unlock.make({}));
    })
  );

  it.effect("keeps Inicio unmounted behind a closing prompt that was open for five minutes", () =>
    Effect.gen(function* () {
      const { time, openApp } = yield* phone;
      const app = yield* openApp;

      yield* app.senses("wait");
      yield* app.does(Login.make({ as: "alice" }));

      const accepting = yield* app
        .does(AnswerOffer.make({ accepted: true }))
        .pipe(Effect.forkScoped({ startImmediately: true }));

      yield* app.becomes("inactive");
      time.setForward("5 minutes");
      yield* app.becomes("active");
      yield* app.becomes("inactive");
      yield* app.senses("match");
      yield* Fiber.join(accepting);

      expect((yield* app.does(State.make({}))).lock.screen).toBe("Opening");
      expect((yield* app.becomes("active")).lock.screen).toBe("App");
    })
  );

  it.effect("ends quietly when the check passes after a logout", () =>
    Effect.gen(function* () {
      const { proxy, openApp } = yield* protectedPhone;
      const app = yield* openApp;
      const answered = yield* Deferred.make<void>();

      yield* app.senses("cancel");
      yield* app.becomes("active");

      const { asked } = yield* proxy.askedNext(logoutPath, heldUntil(Deferred.await(answered)));
      const leaving = yield* Effect.forkScoped(app.does(Logout.make({})));

      yield* asked;
      yield* app.senses("wait");

      const unlocking = yield* Effect.forkScoped(app.does(Unlock.make({})), {
        startImmediately: true,
      });

      yield* Deferred.succeed(answered, undefined);
      yield* Fiber.join(leaving);
      yield* app.senses("match");

      expect((yield* Fiber.join(unlocking)).session).toEqual(signedOut);
    })
  );

  it.effect("offers the button when the lock is known only after Fidy should have asked", () =>
    Effect.gen(function* () {
      const { storage, openApp } = yield* protectedPhone;
      const app = yield* openApp;

      storage.readable = false;
      yield* app.becomes("active");
      storage.readable = true;

      expect((yield* app.does(State.make({}))).lock).toMatchObject({
        screen: "Lock",
        asking: false,
      });
    })
  );

  it.effect("opens Inicio with its notice when its data cannot be loaded", () =>
    Effect.gen(function* () {
      const { proxy, openApp } = yield* protectedPhone;
      const app = yield* openApp;

      proxy.answerNext(totalsPath, unavailable);

      const opened = yield* app.becomes("active");

      expect(opened.lock.screen).toBe("App");
      expect(opened.dashboard._tag).toBe("Failed");
    })
  );

  it.effect.each([
    { unlock: "off", signedInPhone: unprotectedPhone },
    { unlock: "on", signedInPhone: protectedPhone },
  ])(
    "opens Inicio without a connection and loads it once there is one, with unlock $unlock",
    ({ signedInPhone }) =>
      Effect.gen(function* () {
        const { server, proxy, openApp } = yield* signedInPhone;

        yield* proxy.refuseConnections;

        const app = yield* openApp;

        expect(yield* app.becomes("active")).toMatchObject(inicioWithoutUser);
        expect(yield* app.showsTabs).toBe(true);
        expect(yield* app.does(RefreshDashboard.make({}))).toMatchObject(inicioWithoutUser);

        yield* proxy.acceptConnections;

        const loaded = yield* app.does(RefreshDashboard.make({}));

        expect(loaded.session).toMatchObject({ user: { id: server.users.alice } });
        expect(loaded.dashboard._tag).toBe("Ready");
        expect(loaded.feed._tag).toBe("Ready");
      })
  );

  it.effect("opens Inicio when the User read reaches its deadline, without waiting again", () =>
    Effect.gen(function* () {
      const { proxy, time, openApp } = yield* protectedPhone;
      const app = yield* openApp;
      const { asked } = yield* proxy.askedNext(userPath, noAnswer);
      const before = proxy.requests(userPath);

      time.setNextDeadline(asked);

      const opening = yield* Effect.forkScoped(app.becomes("active"));

      yield* asked;
      proxy.answerNext(userPath, unavailable);

      expect(yield* Fiber.join(opening)).toMatchObject(inicioWithoutUser);
      expect(proxy.requests(userPath)).toBe(before + 2);
    })
  );

  it.effect("loads the period chosen while the User was unavailable", () =>
    Effect.gen(function* () {
      const { proxy, openApp } = yield* unprotectedPhone;

      yield* proxy.refuseConnections;

      const app = yield* openApp;

      yield* app.becomes("active");
      yield* proxy.acceptConnections;

      const loaded = yield* app.does(SelectPeriod.make({ period: "last-month" }));

      expect(loaded.dashboard).toMatchObject({ period: "last-month", summary: {} });
      expect(loaded.feed._tag).toBe("Ready");
    })
  );

  it.effect(
    "returns to the login when the server ended the session of an Inicio without User",
    () =>
      Effect.gen(function* () {
        const { server, proxy, openApp, app: earlier } = yield* unprotectedPhone;
        const bearer = Option.getOrThrow(yield* earlier.bearer);

        yield* proxy.refuseConnections;

        const app = yield* openApp;

        yield* app.becomes("active");
        yield* endOnServer(server, bearer);
        yield* proxy.acceptConnections;

        const ended = yield* app.does(RefreshDashboard.make({}));

        expect(ended.session).toEqual(signedOut);
        expect(ended.authentication).toMatchObject({ notice: SessionEnded.make({}) });
        expect(Option.isNone(yield* app.bearer)).toBe(true);
      })
  );

  it.effect("keeps the period chosen while an earlier retry still waited for the User", () =>
    Effect.gen(function* () {
      const { proxy, openApp } = yield* unprotectedPhone;

      yield* proxy.refuseConnections;

      const app = yield* openApp;

      yield* app.becomes("active");
      yield* proxy.acceptConnections;

      const answered = yield* Deferred.make<void>();

      const { asked } = yield* proxy.askedNext(userPath, (forwarded) =>
        Effect.andThen(Deferred.await(answered), unavailable(forwarded))
      );

      const retrying = yield* Effect.forkScoped(app.does(RefreshDashboard.make({})));

      yield* asked;
      yield* app.does(SelectPeriod.make({ period: "last-month" }));
      yield* Deferred.succeed(answered, undefined);

      expect((yield* Fiber.join(retrying)).dashboard).toMatchObject({
        period: "last-month",
        summary: {},
      });
    })
  );

  it.effect("keeps the last of two periods chosen before a refresh", () =>
    Effect.gen(function* () {
      const { proxy, app } = yield* unprotectedPhone;
      const answered = yield* Deferred.make<void>();
      const totals = yield* proxy.askedNext(totalsPath, heldUntil(Deferred.await(answered)));
      const history = yield* proxy.askedNext(historyPath, (forwarded) => forwarded);

      yield* Effect.forkScoped(app.does(SelectPeriod.make({ period: "last-month" })));
      yield* totals.asked;

      const choosing = yield* Effect.forkScoped(
        app.does(SelectPeriod.make({ period: "last-week" }))
      );

      const refreshing = yield* Effect.forkScoped(app.does(RefreshDashboard.make({})));

      yield* history.asked;
      yield* Deferred.succeed(answered, undefined);
      yield* Fiber.join(choosing);

      expect((yield* Fiber.join(refreshing)).dashboard).toMatchObject({
        period: "last-week",
        summary: {},
      });
    })
  );

  it.effect("opens at the login without a connection when no session is stored", () =>
    Effect.gen(function* () {
      const { proxy, openApp } = yield* phone;

      yield* proxy.refuseConnections;

      const app = yield* openApp;

      expect((yield* app.becomes("active")).session).toEqual(signedOut);
      expect(yield* app.showsTabs).toBe(false);
    })
  );

  it.effect("stays at the login with its notice when the User does not load after logging in", () =>
    Effect.gen(function* () {
      const { proxy, openApp } = yield* phone;
      const app = yield* openApp;

      proxy.answerNext(userPath, unavailable, unavailable);

      const failed = yield* app.does(Continue.make({ provider: "google", as: "alice" }));

      expect(failed.session).toEqual(signedOut);
      expect(failed.authentication).toMatchObject({ notice: Unavailable.make({}) });
    })
  );

  it.effect("stays locked when an unlock from before five minutes away finishes later", () =>
    Effect.gen(function* () {
      const { app, time, finishes } = yield* openingPhone;

      yield* app.senses("cancel");

      const back = yield* app.leavesWhile(() => time.setForward("301 seconds"));

      expect(back.lock).toMatchObject({ screen: "Lock", covered: false });
      expect((yield* finishes).lock.screen).toBe("Lock");
    })
  );

  it.effect("waits to ask for the User when Fidy is left again while it comes back", () =>
    Effect.gen(function* () {
      const { holdNextRead, time, app } = yield* protectedPhone;

      yield* app.becomes("background");
      time.setForward("5 minutes");

      const { asked, answers } = yield* holdNextRead;
      const returning = yield* Effect.forkScoped(app.becomes("active"));

      yield* asked;
      yield* app.becomes("inactive");
      yield* answers;
      yield* Fiber.join(returning);

      expect((yield* app.does(State.make({}))).lock).toMatchObject({
        screen: "Lock",
        covered: true,
        asking: true,
      });
      expect((yield* app.becomes("active")).lock.screen).toBe("App");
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

      expect(back.lock).toMatchObject({ screen: "Lock", covered: false, asking: false });

      yield* Fiber.join(dropped);
      yield* app.senses("match");

      expect((yield* app.does(Unlock.make({}))).lock.screen).toBe("App");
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
        expect(loggedOut.lock.screen).toBe("App");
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
        yield* app.becomes("inactive");
        time.setForward("301 seconds");

        return (yield* app.becomes("active")).lock;
      });

      yield* app.senses("cancel");

      expect(yield* returnsAfterFailing).toMatchObject({ screen: "Lock", notice: "LogoutFailed" });

      yield* app.senses("match");

      expect(yield* returnsAfterFailing).toMatchObject({ screen: "App", notice: "LogoutFailed" });
    })
  );

  it.effect("forgets a notice once the User leaves Fidy with it in view", () =>
    Effect.gen(function* () {
      const { proxy, time, app } = yield* protectedPhone;
      const leavesForFiveMinutes = app.leavesWhile(() => time.setForward("5 minutes"));

      yield* app.does(Open.make({ route: Ajustes.make({}) }));
      proxy.answerNext(logoutPath, unavailable);
      yield* Effect.flip(app.does(Logout.make({})));
      yield* app.senses("cancel");

      const locked = yield* leavesForFiveMinutes;

      expect(locked.lock.screen).toBe("Lock");
      expect(locked.lock.notice).toBeUndefined();

      yield* app.senses("mismatch");

      expect((yield* app.does(Unlock.make({}))).lock.notice).toBe("NotConfirmed");

      yield* app.senses("cancel");

      expect((yield* leavesForFiveMinutes).lock.notice).toBeUndefined();
    })
  );

  it.effect("keeps a failed logout that Inicio cannot show until Ajustes does", () =>
    Effect.gen(function* () {
      const { proxy, app } = yield* protectedPhone;

      proxy.answerNext(logoutPath, unavailable);
      yield* Effect.flip(app.does(Logout.make({})));
      yield* app.leavesWhile(() => undefined);

      const settings = yield* app.does(Open.make({ route: Ajustes.make({}) }));

      expect(settings.lock.notice).toBe("LogoutFailed");
    })
  );

  it.effect("keeps a notice behind the prompt that Fidy opens by itself", () =>
    Effect.gen(function* () {
      const { proxy, time, app } = yield* protectedPhone;

      yield* app.becomes("background");
      proxy.answerNext(logoutPath, unavailable);
      yield* Effect.flip(app.does(Logout.make({})));
      time.setForward("5 minutes");
      yield* app.senses("wait");

      const returning = yield* Effect.forkScoped(app.becomes("active"), {
        startImmediately: true,
      });

      yield* app.becomes("inactive");
      yield* app.senses("cancel");
      yield* Fiber.join(returning);

      expect((yield* app.becomes("active")).lock).toMatchObject({
        screen: "Lock",
        notice: "LogoutFailed",
      });
    })
  );

  it.effect("does not ask by itself after the User cancels the check they asked for", () =>
    Effect.gen(function* () {
      const { storage, openApp } = yield* protectedPhone;
      const app = yield* openApp;

      storage.readable = false;
      yield* app.becomes("active");
      storage.readable = true;
      yield* app.does(State.make({}));
      yield* app.senses("cancel");
      yield* app.does(Unlock.make({}));
      yield* app.senses("match");
      yield* app.becomes("inactive");

      expect((yield* app.becomes("active")).lock.screen).toBe("Lock");
    })
  );

  it.effect("opens at a fresh Inicio after five minutes away, wherever the User was", () =>
    Effect.gen(function* () {
      const { server, time, app } = yield* protectedPhone;
      const bar = { currency: "COP", category: categoryIds.restaurantes } as const;

      yield* postToFixture({
        client: yield* HttpClient.HttpClient,
        url: new URL("/seed", server.fixtures),
        body: { as: "alice", ledger: "full" },
      });
      yield* app.does(RefreshDashboard.make({}));

      expect((yield* app.does(FocusBar.make({ bar }))).focusedBars).toEqual({ COP: bar.category });

      yield* app.does(Open.make({ route: Registrar.make({}) }));
      yield* app.does(OpenDetail.make({ detail: Option.some("notes") }));

      const back = yield* app.leavesWhile(() => time.setForward("5 minutes"));

      expect(back.lock.screen).toBe("App");
      expect(back.route).toEqual(Inicio.make({}));
      expect(back.focusedBars).toEqual({});
      expect(back.quickRecord.opened).toEqual(Option.none());
    })
  );

  it.effect("asks by itself once storage answers again after failing on opening", () =>
    Effect.gen(function* () {
      const { storage, openApp } = yield* protectedPhone;
      const app = yield* openApp;

      storage.readable = false;
      yield* app.becomes("active");
      storage.readable = true;

      expect((yield* app.leavesWhile(() => undefined)).lock.screen).toBe("App");
      expect((yield* app.does(State.make({}))).session._tag).toBe("SignedIn");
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

  it.effect("locks after five minutes away and keeps the bearer unused until unlocked", () =>
    Effect.gen(function* () {
      const { proxy, time, app } = yield* protectedPhone;

      yield* app.senses("cancel");

      const almost = yield* app.leavesWhile(() => time.setForward("299 seconds"));

      expect(almost.lock.screen).toBe("App");

      const back = yield* app.leavesWhile(() => time.setForward("5 minutes"));

      expect(back.lock).toMatchObject({ screen: "Lock", covered: false });

      const asked = proxy.requests(totalsPath);

      yield* app.does(SelectPeriod.make({ period: "last-month" }));

      expect(proxy.requests(totalsPath)).toBe(asked);

      yield* app.senses("match");

      expect((yield* app.does(Unlock.make({}))).lock.screen).toBe("App");

      yield* app.does(SelectPeriod.make({ period: "last-month" }));

      expect(proxy.requests(totalsPath)).toBeGreaterThan(asked);
    })
  );

  it.effect("asks again only after another five minutes away, in the app switcher too", () =>
    Effect.gen(function* () {
      const { time, app } = yield* protectedPhone;

      const switchesAppsFor = (away: Duration.Input): Effect.Effect<AppState, SessionFailure> =>
        app
          .becomes("inactive")
          .pipe(
            Effect.andThen(Effect.sync(() => time.setForward(away))),
            Effect.andThen(app.becomes("active"))
          );

      yield* app.senses("cancel");

      expect((yield* switchesAppsFor("5 minutes")).lock.screen).toBe("Lock");

      yield* app.senses("match");

      expect((yield* switchesAppsFor("1 second")).lock.screen).toBe("Lock");
      expect((yield* switchesAppsFor("5 minutes")).lock.screen).toBe("App");
    })
  );

  it.effect("clears a failed logout with the next change in Ajustes", () =>
    Effect.gen(function* () {
      const { proxy, app } = yield* protectedPhone;

      proxy.answerNext(logoutPath, unavailable);
      yield* Effect.flip(app.does(Logout.make({})));

      expect((yield* app.does(State.make({}))).lock.notice).toBe("LogoutFailed");

      const changed = yield* app.does(SetProtection.make({ enabled: false }));

      expect(changed.lock.notice).toBeUndefined();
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

  it.effect("locks after five minutes awake although the phone's clock barely moved", () =>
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

  it.effect("locks after five minutes away even when secure storage stopped answering before", () =>
    Effect.gen(function* () {
      const { storage, time, app } = yield* protectedPhone;

      yield* app.senses("cancel");
      storage.readable = false;
      yield* app.leavesWhile(() => time.setForward("5 seconds"));

      const back = yield* app.leavesWhile(() => time.setForward("5 minutes"));

      expect(back.lock).toMatchObject({ screen: "Lock", protection: "On" });
    })
  );

  it.effect(
    "locks after five minutes away even when the phone lost the stored session before",
    () =>
      Effect.gen(function* () {
        const { memory, time, app } = yield* protectedPhone;

        yield* app.senses("cancel");
        yield* memory.remove;
        yield* app.leavesWhile(() => time.setForward("5 seconds"));

        const back = yield* app.leavesWhile(() => time.setForward("5 minutes"));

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
        covered: false,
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
      yield* app.leavesWhile(() => time.setForward("5 minutes"));
      yield* memory.remove;
      yield* app.senses("match");

      const unlocked = yield* app.does(Unlock.make({}));

      expect(unlocked.session).toEqual(signedOut);
      expect(unlocked.authentication).toEqual(
        Choosing.make({ intent: "login", notice: SessionEnded.make({}) })
      );
      expect(unlocked.lock).toMatchObject({ screen: "App", protection: "Off" });
    })
  );

  it.effect("locks when unlock is stored only after five minutes away", () =>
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
      time.setForward("5 minutes");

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

  it.effect("keeps the bearer unused after five minutes away even before Fidy is in front", () =>
    Effect.gen(function* () {
      const { proxy, time, app } = yield* protectedPhone;
      const answered = yield* Deferred.make<void>();

      const { asked } = yield* proxy.askedNext(categoriesPath, heldUntil(Deferred.await(answered)));

      const loading = yield* Effect.forkScoped(
        app.does(SelectPeriod.make({ period: "last-month" }))
      );

      yield* asked;
      yield* app.becomes("background");
      time.setForward("5 minutes");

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

      expect(back.lock).toMatchObject({ screen: "App", covered: false });
    })
  );

  it.effect("keeps the app covered when a logout finishes while it is not in front", () =>
    Effect.gen(function* () {
      const { app } = yield* protectedPhone;

      yield* app.becomes("inactive");

      expect((yield* app.does(Logout.make({}))).lock.covered).toBe(true);
    })
  );

  it.effect(
    "keeps Inicio unmounted after the User is confirmed until the phone's prompt is gone",
    () =>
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
          covered: false,
        });

        yield* app.senses("match");
        yield* Fiber.join(accepting);

        expect((yield* app.does(State.make({}))).lock).toMatchObject({
          screen: "Opening",
          covered: false,
        });
        expect((yield* app.becomes("active")).lock).toMatchObject({
          screen: "App",
          covered: false,
        });
        expect((yield* app.becomes("inactive")).lock).toMatchObject({
          screen: "App",
          covered: true,
        });

        const reopened = yield* openApp;

        yield* reopened.senses("wait");

        const unlocking = yield* Effect.forkScoped(reopened.becomes("active"), {
          startImmediately: true,
        });

        yield* reopened.becomes("inactive");
        yield* reopened.senses("match");
        yield* Fiber.join(unlocking);

        expect((yield* reopened.does(State.make({}))).lock).toMatchObject({
          screen: "Opening",
          covered: false,
        });
        expect((yield* reopened.becomes("background")).lock.covered).toBe(true);
        expect((yield* reopened.becomes("active")).lock).toMatchObject({
          screen: "App",
          covered: false,
        });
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
      expect(behind.lock.covered).toBe(false);
      expect((yield* app.becomes("background")).lock.covered).toBe(true);
      expect((yield* app.becomes("inactive")).lock.covered).toBe(false);

      yield* Deferred.succeed(answered, undefined);

      expect((yield* Fiber.join(login)).lock.covered).toBe(true);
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

      expect((yield* app.becomes("active")).lock.covered).toBe(false);
      expect((yield* app.becomes("inactive")).lock.covered).toBe(true);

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
        covered: false,
        asking: true,
      });
      expect((yield* app.becomes("background")).lock.covered).toBe(true);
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
      expect(signedUp.lock.screen).toBe("App");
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
        screen: "App",
        protection: "Off",
      });
      expect((yield* app.does(SetProtection.make({ enabled: true }))).lock).toMatchObject({
        screen: "App",
        protection: "On",
      });

      const reopened = yield* openApp;

      expect((yield* reopened.does(State.make({}))).lock.screen).toBe("Lock");

      yield* reopened.does(Logout.make({}));

      expect((yield* reopened.does(Login.make({ as: "bob" }))).lock).toMatchObject({
        screen: "App",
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
      ).toMatchObject({ screen: "App", protection: "Off" });

      yield* app.does(Open.make({ route: Ajustes.make({}) }));

      expect(
        yield* answersAfter(
          SetProtection.make({ enabled: true }),
          Open.make({ route: Inicio.make({}) })
        )
      ).toMatchObject({ screen: "App", protection: "Off" });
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

  it.effect(
    "offers nothing without an enrolled sensor and only the setting once there is one",
    () =>
      Effect.gen(function* () {
        const { openApp } = yield* phone;
        const app = yield* openApp;

        expect((yield* app.does(Login.make({ as: "alice" }))).lock).toMatchObject({
          screen: "App",
          protection: "Unavailable",
        });
        expect((yield* app.senses("match")).lock).toMatchObject({
          screen: "App",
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

        expect(refused.lock).toMatchObject({ screen: "App", protection: "On" });
        expect(refused.lock.notice).toBeUndefined();

        yield* app.senses("match");

        expect((yield* app.does(SetProtection.make({ enabled: false }))).lock).toMatchObject({
          screen: "App",
          protection: "Off",
        });

        const reopened = yield* openApp;

        expect((yield* reopened.does(State.make({}))).lock.screen).toBe("App");

        yield* reopened.does(Logout.make({}));

        expect((yield* reopened.does(Login.make({ as: "bob" }))).lock.screen).toBe("Offer");
      })
  );
});
