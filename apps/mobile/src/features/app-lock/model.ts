import { Clock, Context, DateTime, Duration, Effect, Layer, Option, Predicate, Ref } from "effect";
import { Atom } from "effect/reactivity";
import { authenticationAtom, signedInAtom } from "@/features/authentication/model";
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

type SystemSheet = "None" | "Login" | "Prompt" | "AnsweredPrompt";

type Front = Readonly<{ presence: Presence; sheet: SystemSheet; opening: boolean }>;

const initialFront: Front = { presence: "active", sheet: "None", opening: false };

const frontAtom = Atom.make<Front>(initialFront).pipe(Atom.keepAlive);

const lockedAtom = Atom.make(false).pipe(Atom.keepAlive);

const offerClosedAtom = Atom.make(false).pipe(Atom.keepAlive);

const noticeAtom = Atom.make(Option.none<LockNotice>()).pipe(Atom.keepAlive);

const loggingOutAtom = Atom.make(false).pipe(Atom.keepAlive);

const showsUserAtom = Atom.make(
  (get): boolean =>
    Predicate.isTagged(get(sessionAtom), "SignedIn") ||
    Predicate.isTagged(get(authenticationAtom), "RecoveryCode")
);

const coveredAtom = Atom.make((get): boolean => {
  const { presence, sheet, opening } = get(frontAtom);

  if (opening || presence === "background") return true;

  if (presence === "active") return false;

  return sheet === "None" || (sheet === "Login" && get(showsUserAtom));
});

const protectionOf = ({ enrolled, gated }: Device): AppLockState["protection"] => {
  if (!enrolled) return "Unavailable";

  return gated ? "On" : "Off";
};

const screenAtom = Atom.make((get): AppLockState["screen"] => {
  if (get(lockedAtom)) return "Lock";

  const { enrolled, declined, gated } = get(deviceAtom);
  const loggedIn = get(startedByLoginAtom) && get(signedInAtom) && !get(offerClosedAtom);

  return loggedIn && enrolled && !declined && !gated ? "Offer" : "None";
});

export const appLockAtom = Atom.make((get): AppLockState => {
  const device = get(deviceAtom);

  return {
    screen: get(screenAtom),
    kind: device.kind,
    protection: protectionOf(device),
    ...Option.match(get(noticeAtom), { onNone: () => ({}), onSome: (notice) => ({ notice }) }),
    covered: get(coveredAtom),
    loggingOut: get(loggingOutAtom),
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
  front: Ref.Ref<Front>;
  unasked: Ref.Ref<boolean>;
  leftAt: Ref.Ref<Option.Option<Moment>>;
}>;

const read = <A>({ owner }: Dependencies, atom: Atom.Atom<A>): Effect.Effect<A> =>
  Effect.map(owner.registry, (registry) => registry.get(atom));

const write = <A>({ owner }: Dependencies, atom: Atom.Writable<A>, value: A): Effect.Effect<void> =>
  Effect.flatMap(owner.registry, (registry) => owner.writeIfCurrent(registry, atom, value));

const updateFront = (deps: Dependencies, change: Partial<Front>): Effect.Effect<void> =>
  deps.front.pipe(
    Ref.updateAndGet((front) => ({ ...front, ...change })),
    Effect.flatMap((front) => write(deps, frontAtom, front))
  );

const lock = (deps: Dependencies): Effect.Effect<void> =>
  deps.unasked.pipe(Ref.set(true), Effect.andThen(write(deps, lockedAtom, true)));

const refreshWith = (deps: Dependencies): Effect.Effect<void> =>
  Effect.gen(function* () {
    const phone = yield* Effect.all({
      kind: deps.biometrics.kind,
      enrolled: deps.biometrics.enrolled,
      declined: deps.answer.declined,
    });

    const gate = yield* deps.custody.gate;
    const known = yield* read(deps, deviceAtom);

    yield* updateFront(deps, {});
    yield* write(deps, deviceAtom, { ...phone, gated: gate !== "None" });

    if (phone.enrolled && !known.enrolled && (yield* read(deps, signedInAtom))) {
      yield* write(deps, offerClosedAtom, true);
    }

    if (gate === "Closed" && !(yield* read(deps, lockedAtom))) yield* lock(deps);
  }).pipe(Effect.withSpan("AppLockModel.refresh"));

type Confirmation = Readonly<{
  onConfirmed: Effect.Effect<void, SessionFailure>;
  onRefused: Effect.Effect<void>;
}>;

const confirm = (
  deps: Dependencies,
  { onConfirmed, onRefused }: Confirmation
): Effect.Effect<void> =>
  Effect.gen(function* () {
    if ((yield* Ref.get(deps.front)).sheet === "Prompt") return;

    yield* updateFront(deps, { sheet: "Prompt" });
    yield* deps.biometrics.confirm.pipe(
      Effect.ensuring(updateFront(deps, { sheet: "AnsweredPrompt" })),
      Effect.andThen(onConfirmed),
      Effect.catchTags({
        Unconfirmed: ({ reason }) => (reason === "Failed" ? onRefused : Effect.void),
        SessionFailure: (failure) =>
          Effect.logWarning("The unlock setting was not stored", failureDiagnostic(failure)).pipe(
            Effect.andThen(onRefused)
          ),
      })
    );
  });

const showNotice = (deps: Dependencies, notice: LockNotice): Effect.Effect<void> =>
  write(deps, noticeAtom, Option.some(notice));

const clearNotice = (deps: Dependencies): Effect.Effect<void> =>
  write(deps, noticeAtom, Option.none());

const openWith = (deps: Dependencies): Effect.Effect<void> =>
  Effect.gen(function* () {
    yield* deps.custody.openGate;

    if (Predicate.isTagged(yield* read(deps, sessionAtom), "SignedIn")) {
      return yield* write(deps, lockedAtom, false);
    }

    yield* updateFront(deps, { opening: true });
    yield* write(deps, lockedAtom, false);
    yield* Effect.ensuring(deps.owner.state, updateFront(deps, { opening: false }));
  });

const unlockWith = (deps: Dependencies): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (!(yield* read(deps, lockedAtom))) return;

    yield* clearNotice(deps);
    yield* confirm(deps, {
      onConfirmed: openWith(deps),
      onRefused: showNotice(deps, "NotConfirmed"),
    });
  }).pipe(Effect.withSpan("AppLockModel.unlock"));

const protect = (deps: Dependencies, protection: boolean): Effect.Effect<void, SessionFailure> =>
  deps.custody
    .setGated(protection)
    .pipe(Effect.andThen(write(deps, offerClosedAtom, true)), Effect.andThen(refreshWith(deps)));

const answerOfferWith = (deps: Dependencies): ((accepted: boolean) => Effect.Effect<void>) =>
  Effect.fn("AppLockModel.answerOffer")(function* (accepted: boolean) {
    if ((yield* read(deps, screenAtom)) !== "Offer") return;

    yield* clearNotice(deps);

    if (!accepted) {
      yield* deps.answer.decline;
      yield* write(deps, offerClosedAtom, true);

      return yield* refreshWith(deps);
    }

    yield* confirm(deps, {
      onConfirmed: protect(deps, true),
      onRefused: showNotice(deps, "NotConfirmed"),
    });
  });

const setProtectionWith = (deps: Dependencies): ((enabled: boolean) => Effect.Effect<void>) =>
  Effect.fn("AppLockModel.setProtection")(function* (enabled: boolean) {
    if ((yield* read(deps, screenAtom)) !== "None") return;

    yield* confirm(deps, { onConfirmed: protect(deps, enabled), onRefused: Effect.void });
  });

const logoutWith = (deps: Dependencies): Effect.Effect<SessionState, SessionFailure> =>
  Effect.gen(function* () {
    if (yield* read(deps, loggingOutAtom)) return yield* read(deps, sessionAtom);

    yield* write(deps, loggingOutAtom, true);
    yield* clearNotice(deps);

    return yield* deps.owner.logout.pipe(
      Effect.tapError(() => showNotice(deps, "LogoutFailed")),
      Effect.tap(refreshWith(deps)),
      Effect.ensuring(write(deps, loggingOutAtom, false))
    );
  }).pipe(Effect.withSpan("AppLockModel.logout"));

const isTooLong = Duration.isGreaterThanOrEqualTo(longestAbsence);

const wasAwayTooLong = (left: Moment, returned: Moment): boolean =>
  DateTime.isLessThan(returned.wall, left.wall) ||
  left.wall.pipe(DateTime.distance(returned.wall), isTooLong) ||
  isTooLong(Duration.nanos(returned.awake - left.awake));

const lockAfter = (deps: Dependencies, left: Moment): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (!wasAwayTooLong(left, yield* currentMoment)) return;

    yield* deps.custody.closeGate;

    if (!(yield* read(deps, deviceAtom)).gated) return;

    yield* clearNotice(deps);
    yield* lock(deps);
  });

const arriveAt = (deps: Dependencies, presence: Presence): Effect.Effect<void> =>
  Effect.gen(function* () {
    const prompting = (yield* Ref.get(deps.front)).sheet === "Prompt";
    const login = yield* read(deps, authenticationAtom);
    const behindLogin = Predicate.isTagged(login, "Waiting") ? "Login" : "None";

    yield* updateFront(deps, { presence, sheet: prompting ? "Prompt" : behindLogin });
  });

const returnWith = (deps: Dependencies): Effect.Effect<void> =>
  Effect.gen(function* () {
    const leftAt = yield* Ref.getAndSet(deps.leftAt, Option.none());

    if (Option.isSome(leftAt)) yield* lockAfter(deps, leftAt.value);

    yield* arriveAt(deps, "active");
    yield* refreshWith(deps);

    if (yield* Ref.getAndSet(deps.unasked, false)) yield* unlockWith(deps);
  });

const changePresenceWith = (deps: Dependencies): ((presence: Presence) => Effect.Effect<void>) =>
  Effect.fn("AppLockModel.changePresence")(function* (presence: Presence) {
    if (presence === "active") return yield* returnWith(deps);

    if (presence === "background") {
      const left = yield* currentMoment;

      yield* Ref.update(
        deps.leftAt,
        Option.orElseSome(() => left)
      );
    }

    yield* arriveAt(deps, presence);
  });

export class AppLockModel extends Context.Service<
  AppLockModel,
  {
    readonly state: Effect.Effect<AppLockState>;
    readonly refresh: Effect.Effect<void>;
    readonly unlock: Effect.Effect<void>;
    readonly answerOffer: (accepted: boolean) => Effect.Effect<void>;
    readonly setProtection: (enabled: boolean) => Effect.Effect<void>;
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
      front: yield* Ref.make(initialFront),
      unasked: yield* Ref.make(false),
      leftAt: yield* Ref.make(Option.none<Moment>()),
    };

    return AppLockModel.of({
      state: read(deps, appLockAtom),
      refresh: refreshWith(deps),
      unlock: unlockWith(deps),
      answerOffer: answerOfferWith(deps),
      setProtection: setProtectionWith(deps),
      changePresence: changePresenceWith(deps),
      dismissNotice: clearNotice(deps),
      logout: logoutWith(deps),
    });
  });

  static readonly layer = Layer.effect(this, this.make);
}
