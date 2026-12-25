import {
  Clock,
  Context,
  DateTime,
  Deferred,
  Duration,
  Effect,
  Layer,
  Option,
  Predicate,
  Ref,
  Stream,
} from "effect";
import { Atom, type AtomRegistry } from "effect/reactivity";
import {
  authenticationAtom,
  providerSheetOpenAtom,
  signedInAtom,
} from "@/features/authentication/model";
import type { SessionFailure, SessionState } from "@/session/contract";
import { BearerCustody } from "@/session/custody";
import { WebSessionOwner, sessionAtom, startedByLoginAtom } from "@/session/owner";
import {
  type AppLockState,
  Biometrics,
  type BiometryKind,
  type ConfirmationPurpose,
  type LockNotice,
  OfferAnswer,
  type Presence,
  Unconfirmed,
} from "./contract";

const lockingAbsence = Duration.minutes(1);

type Device = Readonly<{
  kind: BiometryKind;
  enrolled: boolean;
  declined: boolean;
  isProtected: boolean;
}>;

const unreadDevice: Device = {
  kind: "fingerprint",
  enrolled: false,
  declined: false,
  isProtected: false,
};

const readDeviceAtom = Atom.make(Option.none<Device>()).pipe(Atom.keepAlive);

const deviceAtom = Atom.make((get): Device =>
  Option.getOrElse(get(readDeviceAtom), () => unreadDevice)
);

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

const isAwayAtom = Atom.make((get): boolean => {
  const { presence, sheet } = get(frontAtom);

  if (presence !== "inactive") return presence === "background";

  return sheet === "None" || (sheet === "Login" && get(showsUserAtom));
});

const coverAtom = Atom.make((get): AppLockState["cover"] => {
  if (get(isAwayAtom)) return "Away";

  return get(frontAtom).opening && !get(lockedAtom) ? "Opening" : "None";
});

const protectionOf = ({ enrolled, isProtected }: Device): AppLockState["protection"] => {
  if (!enrolled) return "Unavailable";

  return isProtected ? "On" : "Off";
};

const screenAtom = Atom.make((get): AppLockState["screen"] => {
  if (get(lockedAtom)) return "Lock";

  const { enrolled, declined, isProtected } = get(deviceAtom);
  const loggedIn = get(startedByLoginAtom) && get(signedInAtom) && !get(offerClosedAtom);

  return loggedIn && enrolled && !declined && !isProtected ? "Offer" : "None";
});

export const appLockAtom = Atom.make((get): AppLockState => {
  const device = get(deviceAtom);

  return {
    screen: get(screenAtom),
    kind: device.kind,
    protection: protectionOf(device),
    ...Option.match(get(noticeAtom), { onNone: () => ({}), onSome: (notice) => ({ notice }) }),
    cover: get(coverAtom),
    loggingOut: get(loggingOutAtom),
  };
});

type Moment = Readonly<{ wall: DateTime.Utc; awake: bigint }>;

const currentMoment: Effect.Effect<Moment> = Effect.all({
  wall: DateTime.now,
  awake: Clock.monotonicTimeNanos,
});

type Prompt = Deferred.Deferred<never, Unconfirmed>;

type Dependencies = Readonly<{
  owner: WebSessionOwner["Service"];
  custody: BearerCustody["Service"];
  biometrics: Biometrics["Service"];
  answer: OfferAnswer["Service"];
  front: Ref.Ref<Front>;
  prompt: Ref.Ref<Option.Option<Prompt>>;
  unasked: Ref.Ref<boolean>;
  leftAt: Ref.Ref<Option.Option<Moment>>;
}>;

type Registry = AtomRegistry.AtomRegistry;

const read = <A>({ owner }: Dependencies, atom: Atom.Atom<A>): Effect.Effect<A> =>
  Effect.map(owner.registry, (registry) => registry.get(atom));

const updateFront = ({ front, owner }: Dependencies, change: Partial<Front>): Effect.Effect<void> =>
  front.pipe(
    Ref.updateAndGet((current) => ({ ...current, ...change })),
    Effect.flatMap((next) =>
      Effect.flatMap(owner.registry, (registry) => owner.writeIfCurrent(registry, frontAtom, next))
    )
  );

const lock = ({ owner, unasked }: Dependencies, registry: Registry): Effect.Effect<void> =>
  unasked.pipe(Ref.set(true), Effect.andThen(owner.writeIfCurrent(registry, lockedAtom, true)));

const showNotice = (
  { owner }: Dependencies,
  registry: Registry,
  notice: Option.Option<LockNotice>
): Effect.Effect<void> => owner.writeIfCurrent(registry, noticeAtom, notice);

const clearNotice = (deps: Dependencies): Effect.Effect<void> =>
  Effect.flatMap(deps.owner.registry, (registry) => showNotice(deps, registry, Option.none()));

const isTooLong = Duration.isGreaterThanOrEqualTo(lockingAbsence);

const wasAwayTooLong = (left: Moment, returned: Moment): boolean =>
  DateTime.isLessThan(returned.wall, left.wall) ||
  left.wall.pipe(DateTime.distance(returned.wall), isTooLong) ||
  isTooLong(Duration.nanos(returned.awake - left.awake));

const lockWhenAwayTooLong = (deps: Dependencies): Effect.Effect<void> =>
  Effect.gen(function* () {
    const registry = yield* deps.owner.registry;
    const left = yield* Ref.get(deps.leftAt);

    if (Option.isNone(left) || !wasAwayTooLong(left.value, yield* currentMoment)) return;

    yield* deps.custody.closeGate;

    if (!(yield* read(deps, deviceAtom)).isProtected) return;

    if (Option.contains(yield* read(deps, noticeAtom), "NotConfirmed")) {
      yield* showNotice(deps, registry, Option.none());
    }

    yield* lock(deps, registry);
  });

const refreshWith = (deps: Dependencies): Effect.Effect<void> =>
  Effect.gen(function* () {
    const registry = yield* deps.owner.registry;

    yield* updateFront(deps, {});
    yield* lockWhenAwayTooLong(deps);

    const phone = yield* Effect.all({
      kind: deps.biometrics.kind,
      enrolled: deps.biometrics.enrolled,
      declined: deps.answer.declined,
    });

    const gate = yield* deps.custody.gate;
    const known = yield* read(deps, readDeviceAtom);

    const isProtected =
      gate === "Missing" ? Option.exists(known, (device) => device.isProtected) : gate !== "Off";

    yield* deps.owner.writeIfCurrent(
      registry,
      readDeviceAtom,
      Option.some({ ...phone, isProtected })
    );

    const enrolledSince = phone.enrolled && Option.exists(known, ({ enrolled }) => !enrolled);

    if (enrolledSince && (yield* read(deps, signedInAtom))) {
      yield* deps.owner.writeIfCurrent(registry, offerClosedAtom, true);
    }

    if (gate === "Closed" && !(yield* read(deps, lockedAtom))) yield* lock(deps, registry);
  }).pipe(Effect.withSpan("AppLockModel.refresh"));

const openPrompt = (deps: Dependencies): Effect.Effect<Prompt> =>
  Effect.gen(function* () {
    const prompt = yield* Deferred.make<never, Unconfirmed>();

    yield* Ref.set(deps.prompt, Option.some(prompt));
    yield* updateFront(deps, { sheet: "Prompt" });

    return prompt;
  });

const closePrompt = (deps: Dependencies, prompt: Prompt): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (!Option.contains(yield* Ref.get(deps.prompt), prompt)) return;

    yield* Ref.set(deps.prompt, Option.none());
    yield* updateFront(deps, { sheet: "AnsweredPrompt" });
  });

const abandonPrompt = ({ prompt }: Dependencies): Effect.Effect<void> =>
  prompt.pipe(
    Ref.getAndSet(Option.none()),
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.void,
        onSome: Deferred.fail(Unconfirmed.make({ reason: "Cancelled" })),
      })
    )
  );

type Confirmation = Readonly<{
  purpose: ConfirmationPurpose;
  onConfirmed: Effect.Effect<void, SessionFailure>;
  onRefused: Effect.Effect<void>;
}>;

const confirm = (
  deps: Dependencies,
  { purpose, onConfirmed, onRefused }: Confirmation
): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (Option.isSome(yield* Ref.get(deps.prompt))) return;

    yield* Effect.acquireUseRelease(
      openPrompt(deps),
      (prompt) => Effect.raceFirst(deps.biometrics.confirm(purpose), Deferred.await(prompt)),
      (prompt) => closePrompt(deps, prompt)
    ).pipe(
      Effect.andThen(onConfirmed),
      Effect.catchTags({
        Unconfirmed: ({ reason }) => (reason === "Failed" ? onRefused : Effect.void),
        SessionFailure: () => onRefused,
      })
    );
  });

const openWith = (deps: Dependencies, registry: Registry): Effect.Effect<void> =>
  Effect.gen(function* () {
    yield* deps.custody.openGate;

    const unlocked = deps.owner.writeIfCurrent(registry, lockedAtom, false);

    if (Predicate.isTagged(yield* read(deps, sessionAtom), "SignedIn")) return yield* unlocked;

    yield* updateFront(deps, { opening: true });
    yield* unlocked;
    yield* Effect.ensuring(deps.owner.state, updateFront(deps, { opening: false }));
  });

const askToUnlock = (deps: Dependencies): Effect.Effect<void> =>
  Effect.gen(function* () {
    const registry = yield* deps.owner.registry;

    if (!(yield* read(deps, lockedAtom))) return;

    yield* confirm(deps, {
      purpose: "Unlock",
      onConfirmed: openWith(deps, registry),
      onRefused: showNotice(deps, registry, Option.some("NotConfirmed")),
    });
  }).pipe(Effect.withSpan("AppLockModel.unlock"));

const protect = (deps: Dependencies, protection: boolean): Effect.Effect<void, SessionFailure> =>
  Effect.gen(function* () {
    const registry = yield* deps.owner.registry;

    yield* deps.custody.setProtection(protection);
    yield* deps.owner.writeIfCurrent(registry, offerClosedAtom, true);
    yield* refreshWith(deps);
  });

const answerOfferWith = (deps: Dependencies): ((accepted: boolean) => Effect.Effect<void>) =>
  Effect.fn("AppLockModel.answerOffer")(function* (accepted: boolean) {
    const registry = yield* deps.owner.registry;

    if ((yield* read(deps, screenAtom)) !== "Offer") return;

    yield* clearNotice(deps);

    if (!accepted) {
      yield* deps.answer.decline;
      yield* deps.owner.writeIfCurrent(registry, offerClosedAtom, true);

      return yield* refreshWith(deps);
    }

    yield* confirm(deps, {
      purpose: "ChangeSetting",
      onConfirmed: protect(deps, true),
      onRefused: showNotice(deps, registry, Option.some("NotConfirmed")),
    });
  });

const setProtectionWith = (deps: Dependencies): ((enabled: boolean) => Effect.Effect<void>) =>
  Effect.fn("AppLockModel.setProtection")(function* (enabled: boolean) {
    if ((yield* read(deps, screenAtom)) !== "None") return;

    yield* confirm(deps, {
      purpose: "ChangeSetting",
      onConfirmed: protect(deps, enabled),
      onRefused: Effect.void,
    });
  });

const logoutWith = (deps: Dependencies): Effect.Effect<SessionState, SessionFailure> =>
  Effect.gen(function* () {
    const registry = yield* deps.owner.registry;

    if (yield* read(deps, loggingOutAtom)) return yield* read(deps, sessionAtom);

    yield* deps.owner.writeIfCurrent(registry, loggingOutAtom, true);
    yield* clearNotice(deps);

    return yield* deps.owner.logout.pipe(
      Effect.tapError(() => showNotice(deps, registry, Option.some("LogoutFailed"))),
      Effect.tap(refreshWith(deps)),
      Effect.ensuring(deps.owner.writeIfCurrent(registry, loggingOutAtom, false))
    );
  }).pipe(Effect.withSpan("AppLockModel.logout"));

const arriveAt = (deps: Dependencies, presence: Presence): Effect.Effect<void> =>
  Effect.gen(function* () {
    const prompting = Option.isSome(yield* Ref.get(deps.prompt));
    const behindLogin = (yield* read(deps, providerSheetOpenAtom)) ? "Login" : "None";

    yield* updateFront(deps, { presence, sheet: prompting ? "Prompt" : behindLogin });
  });

const returnWith = (deps: Dependencies): Effect.Effect<void> =>
  Effect.gen(function* () {
    yield* lockWhenAwayTooLong(deps);

    const left = yield* Ref.getAndSet(deps.leftAt, Option.none());

    if (Option.isSome(left)) yield* abandonPrompt(deps);

    yield* arriveAt(deps, "active");
    yield* refreshWith(deps);

    if (yield* Ref.getAndSet(deps.unasked, false)) yield* askToUnlock(deps);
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
      prompt: yield* Ref.make(Option.none<Prompt>()),
      unasked: yield* Ref.make(false),
      leftAt: yield* Ref.make(Option.none<Moment>()),
    };

    yield* deps.owner.registries.pipe(
      Stream.runForEach(() => refreshWith(deps)),
      Effect.forkScoped
    );

    return AppLockModel.of({
      state: read(deps, appLockAtom),
      refresh: refreshWith(deps),
      unlock: Effect.andThen(clearNotice(deps), askToUnlock(deps)),
      answerOffer: answerOfferWith(deps),
      setProtection: setProtectionWith(deps),
      changePresence: changePresenceWith(deps),
      dismissNotice: clearNotice(deps),
      logout: logoutWith(deps),
    });
  });

  static readonly layer = Layer.effect(this, this.make);
}
