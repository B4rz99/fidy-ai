import { Clock, Context, DateTime, Duration, Effect, Layer, Option, Predicate, Ref } from "effect";
import { Atom } from "effect/reactivity";
import { authenticationAtom } from "@/features/authentication/model";
import type { SessionFailure, SessionState } from "@/session/contract";
import { BearerCustody } from "@/session/custody";
import { WebSessionOwner, sessionAtom, startedByLoginAtom } from "@/session/owner";
import { failureDiagnostic } from "@/transport/diagnostics";
import {
  type AppLockState,
  Biometrics,
  type BiometryKind,
  type LockNotice,
  OfferAnswer,
  type Presence,
} from "./contract";

const longestAbsence = Duration.minutes(1);

type Device = Readonly<{
  kind: BiometryKind;
  enrolled: boolean;
  declined: boolean;
  gated: boolean;
}>;

const deviceAtom = Atom.make<Device>({
  kind: "fingerprint",
  enrolled: false,
  declined: false,
  gated: false,
}).pipe(Atom.keepAlive);

export const lockedAtAtom = Atom.make(Option.none<DateTime.Utc>()).pipe(Atom.keepAlive);

const noticeAtom = Atom.make(Option.none<LockNotice>()).pipe(Atom.keepAlive);

const coveredAtom = Atom.make(false).pipe(Atom.keepAlive);

const settingOf = ({ enrolled, gated }: Device): AppLockState["setting"] => {
  if (!enrolled) return "Unavailable";

  return gated ? "On" : "Off";
};

const screenAtom = Atom.make((get): AppLockState["screen"] => {
  if (Option.isSome(get(lockedAtAtom))) return "Lock";

  const { enrolled, declined, gated } = get(deviceAtom);
  const loggedIn = get(startedByLoginAtom) && Predicate.isTagged(get(sessionAtom), "SignedIn");

  return loggedIn && enrolled && !declined && !gated ? "Offer" : "None";
});

export const appLockAtom = Atom.make((get): AppLockState => {
  const device = get(deviceAtom);

  return {
    screen: get(screenAtom),
    kind: device.kind,
    setting: settingOf(device),
    ...Option.match(get(noticeAtom), { onNone: () => ({}), onSome: (notice) => ({ notice }) }),
    covered: get(coveredAtom),
  };
});

type Moment = Readonly<{ wall: DateTime.Utc; awake: bigint }>;

const currentMoment: Effect.Effect<Moment> = Effect.all({
  wall: DateTime.now,
  awake: Clock.monotonicTimeNanos,
});

type Dependencies = Readonly<{
  owner: WebSessionOwner["Service"];
  custody: BearerCustody["Service"];
  biometrics: Biometrics["Service"];
  answer: OfferAnswer["Service"];
  confirming: Ref.Ref<boolean>;
  opening: Ref.Ref<boolean>;
  presence: Ref.Ref<Presence>;
  leftAt: Ref.Ref<Option.Option<Moment>>;
}>;

const read = <A>({ owner }: Dependencies, atom: Atom.Atom<A>): Effect.Effect<A> =>
  Effect.map(owner.registry, (registry) => registry.get(atom));

const write = <A>({ owner }: Dependencies, atom: Atom.Writable<A>, value: A): Effect.Effect<void> =>
  Effect.flatMap(owner.registry, (registry) => owner.writeIfCurrent(registry, atom, value));

const isClosed = ({ custody }: Dependencies): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    return Option.isSome(yield* custody.stored) && Option.isNone(yield* custody.usable);
  });

const cover = (deps: Dependencies): Effect.Effect<void> =>
  Effect.gen(function* () {
    const presence = yield* Ref.get(deps.presence);
    const confirming = yield* Ref.get(deps.confirming);
    const opening = yield* Ref.get(deps.opening);
    const login = yield* read(deps, authenticationAtom);
    const behindSystemSheet = confirming || Predicate.isTagged(login, "Waiting");
    const inFront = presence === "active" || (presence === "inactive" && behindSystemSheet);

    yield* write(deps, coveredAtom, opening || !inFront);
  });

const lock = (deps: Dependencies): Effect.Effect<void> =>
  Effect.flatMap(DateTime.now, (now) => write(deps, lockedAtAtom, Option.some(now)));

const refreshWith = (deps: Dependencies): Effect.Effect<void> =>
  Effect.gen(function* () {
    const { owner, custody, biometrics, answer } = deps;
    const registry = yield* owner.registry;

    const device = yield* Effect.all({
      kind: biometrics.kind,
      enrolled: biometrics.enrolled,
      declined: answer.declined,
      gated: custody.gated,
    });

    yield* owner.writeIfCurrent(registry, deviceAtom, device);

    if (Option.isNone(yield* read(deps, lockedAtAtom)) && (yield* isClosed(deps))) {
      yield* lock(deps);
    }
  }).pipe(Effect.withSpan("AppLockModel.refresh"));

type Confirmation = Readonly<{
  onConfirmed: Effect.Effect<void, SessionFailure>;
  onRefused: Effect.Effect<void>;
}>;

const confirm = (
  { biometrics, confirming }: Dependencies,
  { onConfirmed, onRefused }: Confirmation
): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (yield* Ref.getAndSet(confirming, true)) return;

    yield* biometrics.confirm.pipe(
      Effect.andThen(onConfirmed),
      Effect.catchTags({
        Unconfirmed: ({ reason }) => (reason === "Failed" ? onRefused : Effect.void),
        SessionFailure: (failure) =>
          Effect.logWarning("The unlock setting was not stored", failureDiagnostic(failure)).pipe(
            Effect.andThen(onRefused)
          ),
      }),
      Effect.ensuring(Ref.set(confirming, false))
    );
  });

const showNotice = (deps: Dependencies, notice: LockNotice): Effect.Effect<void> =>
  write(deps, noticeAtom, Option.some(notice));

const clearNotice = (deps: Dependencies): Effect.Effect<void> =>
  write(deps, noticeAtom, Option.none());

const openWith = (deps: Dependencies): Effect.Effect<void> =>
  Effect.gen(function* () {
    yield* deps.custody.openGate;

    if (!Predicate.isTagged(yield* read(deps, sessionAtom), "SignedIn")) {
      yield* Ref.set(deps.opening, true);
      yield* Effect.andThen(cover(deps), deps.owner.state).pipe(
        Effect.ensuring(Ref.set(deps.opening, false))
      );
    }

    yield* write(deps, lockedAtAtom, Option.none());
    yield* cover(deps);
  });

const unlockWith = (deps: Dependencies): Effect.Effect<void> =>
  Effect.gen(function* () {
    if ((yield* read(deps, screenAtom)) !== "Lock") return;

    yield* clearNotice(deps);
    yield* confirm(deps, {
      onConfirmed: openWith(deps),
      onRefused: showNotice(deps, "NotConfirmed"),
    });
  }).pipe(Effect.withSpan("AppLockModel.unlock"));

const protect = (deps: Dependencies, gated: boolean): Effect.Effect<void, SessionFailure> =>
  deps.custody
    .setGated(gated)
    .pipe(Effect.andThen(deps.answer.remember(!gated)), Effect.andThen(refreshWith(deps)));

const answerOfferWith = (deps: Dependencies): ((accepted: boolean) => Effect.Effect<void>) =>
  Effect.fn("AppLockModel.answerOffer")(function* (accepted: boolean) {
    if ((yield* read(deps, screenAtom)) !== "Offer") return;

    yield* clearNotice(deps);

    if (!accepted) {
      return yield* Effect.andThen(deps.answer.remember(true), refreshWith(deps));
    }

    yield* confirm(deps, {
      onConfirmed: protect(deps, true),
      onRefused: showNotice(deps, "NotConfirmed"),
    });
  });

const isTooLong = Duration.isGreaterThanOrEqualTo(longestAbsence);

const wasAwayTooLong = (left: Moment, returned: Moment): boolean =>
  DateTime.isLessThan(returned.wall, left.wall) ||
  left.wall.pipe(DateTime.distance(returned.wall), isTooLong) ||
  isTooLong(Duration.nanos(returned.awake - left.awake));

const returnWith = (deps: Dependencies): Effect.Effect<void> =>
  Effect.gen(function* () {
    const leftAt = yield* Ref.getAndSet(deps.leftAt, Option.none());

    const returned = yield* currentMoment;

    if (Option.exists(leftAt, (left) => wasAwayTooLong(left, returned))) {
      yield* deps.custody.closeGate;

      if (yield* isClosed(deps)) {
        yield* clearNotice(deps);
        yield* lock(deps);
      }
    }

    yield* refreshWith(deps);
  }).pipe(Effect.ensuring(cover(deps)));

const changePresenceWith = (deps: Dependencies): ((presence: Presence) => Effect.Effect<void>) =>
  Effect.fn("AppLockModel.changePresence")(function* (presence: Presence) {
    yield* Ref.set(deps.presence, presence);

    if (presence === "active") return yield* returnWith(deps);

    if (presence === "background") {
      const left = yield* currentMoment;

      yield* Ref.update(
        deps.leftAt,
        Option.orElseSome(() => left)
      );
    }

    yield* cover(deps);
  });

export class AppLockModel extends Context.Service<
  AppLockModel,
  {
    readonly state: Effect.Effect<AppLockState>;
    readonly refresh: Effect.Effect<void>;
    readonly unlock: Effect.Effect<void>;
    readonly answerOffer: (accepted: boolean) => Effect.Effect<void>;
    readonly setUnlock: (enabled: boolean) => Effect.Effect<void>;
    readonly changePresence: (presence: Presence) => Effect.Effect<void>;
    readonly dismissNotice: Effect.Effect<void>;
    readonly logout: Effect.Effect<SessionState, SessionFailure>;
  }
>()("@fidy/mobile/features/app-lock/model/AppLockModel") {
  static readonly make = Effect.gen(function* () {
    const deps: Dependencies = {
      owner: yield* WebSessionOwner,
      custody: yield* BearerCustody,
      biometrics: yield* Biometrics,
      answer: yield* OfferAnswer,
      confirming: yield* Ref.make(false),
      opening: yield* Ref.make(false),
      presence: yield* Ref.make<Presence>("active"),
      leftAt: yield* Ref.make(Option.none<Moment>()),
    };

    return AppLockModel.of({
      state: read(deps, appLockAtom),
      refresh: refreshWith(deps),
      unlock: unlockWith(deps),
      answerOffer: answerOfferWith(deps),
      setUnlock: Effect.fn("AppLockModel.setUnlock")((enabled) =>
        confirm(deps, {
          onConfirmed: protect(deps, enabled),
          onRefused: Effect.void,
        })
      ),
      changePresence: changePresenceWith(deps),
      dismissNotice: clearNotice(deps),
      logout: clearNotice(deps).pipe(
        Effect.andThen(deps.owner.logout),
        Effect.tapError(() => showNotice(deps, "LogoutFailed")),
        Effect.withSpan("AppLockModel.logout")
      ),
    });
  });

  static readonly layer = Layer.effect(this, this.make);
}
