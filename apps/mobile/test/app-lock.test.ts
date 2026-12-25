import { BunServices } from "@effect/platform-bun";
import { expect, it } from "@effect/vitest";
import { Clock, Duration, Effect, Layer, Option, Redacted, Schema } from "effect";
import type { SensorAnswer } from "@/commands/biometrics.fixture";
import {
  type AppCommand,
  type AppState,
  Continue,
  Login,
  Logout,
  SensorAnswers,
  State,
  runCommand,
} from "@/commands/catalog";
import {
  AnswerOffer,
  ChangePresence,
  type Presence,
  SetUnlock,
  Unlock,
} from "@/features/app-lock/contract";
import { Waiting } from "@/features/authentication/contract";
import { SelectPeriod } from "@/features/dashboard/contract";
import { nativeHttpClient } from "@/runtime";
import { type SessionFailure, signedOut } from "@/session/contract";
import { SecureStorage } from "@/session/secure-storage";
import { localApp, storedBearer, userStatus } from "./local-app";
import { LocalServerProcess, localServer } from "./local-server";
import {
  logoutPath,
  noAnswer,
  pairingProxy,
  redeemPath,
  unavailable,
  userPath,
} from "./pairing-proxy";

const totalsPath = "/transactions/totals";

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

const phone = Effect.gen(function* () {
  const server = yield* localServer;
  const proxy = yield* pairingProxy(server.api);
  const storage = Layer.succeed(SecureStorage, yield* SecureStorage.makeMemory);
  const time = yield* stoppedClock;

  const openApp = Effect.gen(function* () {
    const inApp = yield* localApp({ api: proxy.api, fixtures: server.fixtures }, storage);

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

  return { server, proxy, time, openApp };
});

const protectedPhone = Effect.gen(function* () {
  const { server, proxy, time, openApp } = yield* phone;
  const app = yield* openApp;

  yield* app.senses("match");
  yield* app.does(Login.make({ as: "alice" }));
  yield* app.does(AnswerOffer.make({ accepted: true }));

  return { server, proxy, time, openApp, app };
});

it.layer(
  LocalServerProcess.layer.pipe(
    Layer.provideMerge(Layer.merge(BunServices.layer, nativeHttpClient))
  ),
  { excludeTestServices: true }
)("the app lock", (it) => {
  it.effect("asks the server for nothing on opening until the User is confirmed", () =>
    Effect.gen(function* () {
      const { server, proxy, openApp } = yield* protectedPhone;
      const app = yield* openApp;
      const asked = proxy.requests(userPath);
      const locked = yield* app.does(State.make({}));

      expect(locked.lock.screen).toBe("Lock");
      expect(locked.session).toEqual(signedOut);
      expect(proxy.requests(userPath)).toBe(asked);

      yield* app.senses("match");

      const unlocked = yield* app.does(Unlock.make({}));

      expect(unlocked.lock.screen).toBe("None");
      expect(unlocked.session).toMatchObject({ user: { id: server.users.alice } });
    })
  );

  it.effect("stays locked when the sensor refuses, and only a refusal shows a notice", () =>
    Effect.gen(function* () {
      const { proxy, openApp } = yield* protectedPhone;
      const app = yield* openApp;
      const asked = proxy.requests(userPath);

      yield* app.senses("mismatch");

      const refused = yield* app.does(Unlock.make({}));

      expect(refused.lock).toMatchObject({ screen: "Lock", notice: "NotConfirmed" });

      yield* app.senses("cancel");

      const cancelled = yield* app.does(Unlock.make({}));

      expect(cancelled.lock.screen).toBe("Lock");
      expect(cancelled.lock.notice).toBeUndefined();
      expect(proxy.requests(userPath)).toBe(asked);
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
          setting: "Off",
        });
      })
  );

  it.effect("stays locked and signed in when logging out does not reach the server", () =>
    Effect.gen(function* () {
      const { proxy, openApp } = yield* protectedPhone;
      const app = yield* openApp;

      proxy.answerNext(logoutPath, unavailable);

      expect((yield* Effect.flip(app.does(Logout.make({})))).reason).toBe("Unavailable");
      expect((yield* app.does(State.make({}))).lock).toMatchObject({
        screen: "Lock",
        notice: "LogoutFailed",
      });
      expect(Option.isSome(yield* app.bearer)).toBe(true);
    })
  );

  it.effect("locks after a minute away and keeps the bearer unused until unlocked", () =>
    Effect.gen(function* () {
      const { proxy, time, app } = yield* protectedPhone;
      const almost = yield* app.leavesWhile(() => time.setForward("59 seconds"));

      expect(almost.lock.screen).toBe("None");

      const back = yield* app.leavesWhile(() => time.setForward("60 seconds"));

      expect(back.lock).toMatchObject({ screen: "Lock", covered: false });

      const asked = proxy.requests(totalsPath);

      yield* app.does(SelectPeriod.make({ period: "last-month" }));

      expect(proxy.requests(totalsPath)).toBe(asked);
      expect((yield* app.does(Unlock.make({}))).lock.screen).toBe("None");

      yield* app.does(SelectPeriod.make({ period: "last-month" }));

      expect(proxy.requests(totalsPath)).toBe(asked + 1);
    })
  );

  it.effect("locks after a minute away even when the phone's clock was set back", () =>
    Effect.gen(function* () {
      const { time, app } = yield* protectedPhone;

      const back = yield* app.leavesWhile(() => {
        time.stayAwake("5 minutes");
        time.setForward("5 seconds");
      });

      expect(back.lock.screen).toBe("Lock");

      yield* app.does(Unlock.make({}));

      const earlier = yield* app.leavesWhile(() => time.setBack("1 second"));

      expect(earlier.lock.screen).toBe("Lock");
    })
  );

  it.effect("covers the app whenever it is not in front, with unlock on or off", () =>
    Effect.gen(function* () {
      const { time, openApp } = yield* phone;
      const app = yield* openApp;

      yield* app.does(Login.make({ as: "alice" }));

      expect((yield* app.becomes("inactive")).lock.covered).toBe(true);
      expect((yield* app.becomes("background")).lock.covered).toBe(true);
      expect((yield* app.becomes("active")).lock.covered).toBe(false);

      const back = yield* app.leavesWhile(() => time.setForward("2 hours"));

      expect(back.lock).toMatchObject({ screen: "None", covered: false });
    })
  );

  it.effect("keeps a login visible behind the provider's sheet", () =>
    Effect.gen(function* () {
      const { proxy, openApp } = yield* phone;
      const app = yield* openApp;
      const { asked } = yield* proxy.askedNext(redeemPath, noAnswer);

      yield* Effect.forkScoped(app.does(Continue.make({ provider: "google", as: "alice" })));
      yield* asked;

      const behind = yield* app.becomes("inactive");

      expect(Schema.is(Waiting)(behind.authentication)).toBe(true);
      expect(behind.lock.covered).toBe(false);
      expect((yield* app.becomes("background")).lock.covered).toBe(true);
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
      });
      expect((yield* app.becomes("background")).lock.covered).toBe(true);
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
        setting: "Off",
      });

      yield* app.does(Logout.make({}));

      expect((yield* app.does(Login.make({ as: "bob" }))).lock.screen).toBe("None");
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
        setting: "Off",
        notice: "NotConfirmed",
      });

      yield* app.senses("cancel");

      const cancelled = yield* app.does(AnswerOffer.make({ accepted: true }));

      expect(cancelled.lock).toMatchObject({ screen: "Offer", setting: "Off" });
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
          screen: "None",
          setting: "Unavailable",
        });

        const reopened = yield* openApp;

        yield* reopened.senses("match");

        expect((yield* reopened.does(State.make({}))).lock).toMatchObject({
          screen: "None",
          setting: "Off",
        });
      })
  );

  it.effect("changes the setting only when the User is confirmed", () =>
    Effect.gen(function* () {
      const { openApp, app } = yield* protectedPhone;

      yield* app.senses("mismatch");

      const refused = yield* app.does(SetUnlock.make({ enabled: false }));

      expect(refused.lock).toMatchObject({ screen: "None", setting: "On" });
      expect(refused.lock.notice).toBeUndefined();

      yield* app.senses("match");

      expect((yield* app.does(SetUnlock.make({ enabled: false }))).lock.setting).toBe("Off");
      expect((yield* (yield* openApp).does(State.make({}))).lock.screen).toBe("None");
    })
  );
});
