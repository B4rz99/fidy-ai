import {
  Context,
  Deferred,
  Duration,
  Effect,
  Layer,
  Match,
  Option,
  Predicate,
  Ref,
  Result,
  Stream,
} from "effect";
import { Atom, type AtomRegistry } from "effect/reactivity";
import {
  authenticationAtom,
  loggedInThisRunAtom,
  providerSheetOpenAtom,
  signedInAtom,
} from "@/features/authentication/model";
import type { SessionFailure, SessionState } from "@/session/contract";
import { BearerCustody, type Gate } from "@/session/custody";
import type { AppRoute } from "@/navigation/routes";
import { WebSessionOwner, loggingOutAtom, sessionAtom } from "@/session/owner";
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

type SystemSheet = "None" | "Login" | "Prompt";

type Front = Readonly<{ presence: Presence; sheet: SystemSheet; opening: boolean }>;

const initialFront: Front = { presence: "active", sheet: "None", opening: false };

const frontAtom = Atom.make<Front>(initialFront).pipe(Atom.keepAlive);

const lockedAtom = Atom.make(false).pipe(Atom.keepAlive);

const offerClosedAtom = Atom.make(false).pipe(Atom.keepAlive);

const noticeAtom = Atom.make(Option.none<LockNotice>()).pipe(Atom.keepAlive);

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
  const offers = get(loggedInThisRunAtom) && !get(offerClosedAtom);

  return offers && enrolled && !declined && !isProtected ? "Offer" : "None";
});

const shownNoticeAtom = Atom.make((get) =>
  Option.filter(
    get(noticeAtom),
    (notice) =>
      get(coverAtom) === "None" && (notice === "LogoutFailed" || get(screenAtom) !== "None")
  )
);

export const appLockAtom = Atom.make((get): AppLockState => {
  const device = get(deviceAtom);

  return {
    screen: get(screenAtom),
    kind: device.kind,
    protection: protectionOf(device),
    ...Option.match(get(shownNoticeAtom), { onNone: () => ({}), onSome: (notice) => ({ notice }) }),
    cover: get(coverAtom),
    loggingOut: get(loggingOutAtom),
  };
});

type Prompt = Deferred.Deferred<never, Unconfirmed>;

type Parts = Readonly<{
  owner: WebSessionOwner["Service"];
  custody: BearerCustody["Service"];
  biometrics: Biometrics["Service"];
  answer: OfferAnswer["Service"];
  front: Ref.Ref<Front>;
  prompt: Ref.Ref<Option.Option<Prompt>>;
  owesPrompt: Ref.Ref<boolean>;
  inSettings: Ref.Ref<boolean>;
}>;

type Registry = AtomRegistry.AtomRegistry;

const read = <A>({ owner }: Parts, atom: Atom.Atom<A>): Effect.Effect<A> =>
  Effect.map(owner.registry, (registry) => registry.get(atom));

const updateFront = ({ front, owner }: Parts, change: Partial<Front>): Effect.Effect<void> =>
  front.pipe(
    Ref.updateAndGet((current) => ({ ...current, ...change })),
    Effect.flatMap((next) =>
      Effect.flatMap(owner.registry, (registry) => owner.writeIfCurrent(registry, frontAtom, next))
    )
  );

const publishFront = (deps: Parts): Effect.Effect<void> => updateFront(deps, {});

const coverUntilInFront = (deps: Parts): Effect.Effect<void> =>
  updateFront(deps, { sheet: "None" });

const lock = ({ owner, owesPrompt }: Parts, registry: Registry): Effect.Effect<void> =>
  owesPrompt.pipe(Ref.set(true), Effect.andThen(owner.writeIfCurrent(registry, lockedAtom, true)));

const showNotice = (
  { owner }: Parts,
  registry: Registry,
  notice: Option.Option<LockNotice>
): Effect.Effect<void> => owner.writeIfCurrent(registry, noticeAtom, notice);

const clearNotice = (deps: Parts): Effect.Effect<void> =>
  Effect.flatMap(deps.owner.registry, (registry) => showNotice(deps, registry, Option.none()));

const lockWhenAwayTooLong = (deps: Parts): Effect.Effect<void> =>
  Effect.gen(function* () {
    const registry = yield* deps.owner.registry;

    if (!(yield* deps.custody.closeGateWhenAwayTooLong)) return;

    if ((yield* read(deps, deviceAtom)).isProtected) yield* lock(deps, registry);
  });

const decideIsProtected = (
  gate: Result.Result<Gate, SessionFailure>,
  known: Option.Option<Device>
): Option.Option<boolean> => {
  const lastKnown = Option.map(known, ({ isProtected }) => isProtected);

  return Result.match(gate, {
    onFailure: () => lastKnown,
    onSuccess: (found) =>
      Match.value(found).pipe(
        Match.when("Missing", () => lastKnown.pipe(Option.orElseSome(() => false))),
        Match.when("Off", () => Option.some(false)),
        Match.whenOr("Open", "Closed", () => Option.some(true)),
        Match.exhaustive
      ),
  });
};

const refreshWith = (deps: Parts): Effect.Effect<void> =>
  Effect.gen(function* () {
    const registry = yield* deps.owner.registry;

    yield* publishFront(deps);
    yield* lockWhenAwayTooLong(deps);

    const phone = yield* Effect.all({
      kind: deps.biometrics.kind,
      enrolled: deps.biometrics.enrolled,
      declined: deps.answer.declined,
    });

    const gate = yield* Effect.result(deps.custody.gate);
    const known = yield* read(deps, readDeviceAtom);

    const isProtected = decideIsProtected(gate, known);

    if (Option.isSome(isProtected)) {
      yield* deps.owner.writeIfCurrent(
        registry,
        readDeviceAtom,
        Option.some({ ...phone, isProtected: isProtected.value })
      );
    }

    const newlyEnrolled = phone.enrolled && Option.exists(known, ({ enrolled }) => !enrolled);

    if (newlyEnrolled && (yield* read(deps, signedInAtom))) {
      yield* deps.owner.writeIfCurrent(registry, offerClosedAtom, true);
    }

    const isClosed = gate.pipe(
      Result.getSuccess,
      Option.exists((found) => found === "Closed")
    );

    if (isClosed && !(yield* read(deps, lockedAtom))) yield* lock(deps, registry);
  }).pipe(Effect.withSpan("AppLockModel.refresh"));

const claimPrompt = (deps: Parts): Effect.Effect<Prompt, Unconfirmed> =>
  Effect.gen(function* () {
    const prompt = yield* Deferred.make<never, Unconfirmed>();

    const open = yield* Ref.getAndUpdate(
      deps.prompt,
      Option.orElseSome(() => prompt)
    );

    if (Option.isSome(open)) return yield* Unconfirmed.make({ reason: "Cancelled" });

    yield* updateFront(deps, { sheet: "Prompt" });

    return prompt;
  });

const isInFront = ({ front }: Parts): Effect.Effect<boolean> =>
  front.pipe(
    Ref.get,
    Effect.map(({ presence }) => presence === "active")
  );

const closePrompt = (deps: Parts, prompt: Prompt): Effect.Effect<void> =>
  Effect.gen(function* () {
    const open = yield* Ref.getAndUpdate(
      deps.prompt,
      Option.filter((current) => current !== prompt)
    );

    if (!Option.contains(open, prompt) || (yield* isInFront(deps))) return;

    yield* deps.custody.startAbsence(lockingAbsence);
  });

const abandonPrompt = ({ prompt }: Parts): Effect.Effect<void> =>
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
  onFailed: Effect.Effect<void>;
}>;

const confirm = (
  deps: Parts,
  { purpose, onConfirmed, onFailed }: Confirmation
): Effect.Effect<void> =>
  Effect.acquireUseRelease(
    claimPrompt(deps),
    (prompt) => Effect.raceFirst(deps.biometrics.confirm(purpose), Deferred.await(prompt)),
    (prompt) => closePrompt(deps, prompt)
  ).pipe(
    Effect.andThen(onConfirmed),
    Effect.catchTags({
      Unconfirmed: ({ reason }) => (reason === "Failed" ? onFailed : Effect.void),
      SessionFailure: () => onFailed,
    })
  );

const closeAndLock = ({ custody, owner }: Parts, registry: Registry): Effect.Effect<void> =>
  Effect.andThen(custody.closeGate, owner.writeIfCurrent(registry, lockedAtom, true));

const openWith = (deps: Parts, registry: Registry): Effect.Effect<void, SessionFailure> =>
  Effect.gen(function* () {
    const isLoaded = Predicate.isTagged(yield* read(deps, sessionAtom), "SignedIn");

    yield* updateFront(deps, { sheet: "None", opening: !isLoaded });
    yield* deps.custody.openGate;
    yield* deps.owner.writeIfCurrent(registry, lockedAtom, false);

    const gate = yield* deps.custody.gate.pipe(Effect.tapError(() => closeAndLock(deps, registry)));

    if (gate === "Missing") {
      yield* Effect.logWarning("There was no stored session to unlock");
      yield* deps.owner.endIfCurrent(registry);
    } else if (!isLoaded) {
      yield* deps.owner.state;
    }
  }).pipe(Effect.ensuring(updateFront(deps, { opening: false })));

const askToUnlock = (deps: Parts): Effect.Effect<void> =>
  Effect.gen(function* () {
    const registry = yield* deps.owner.registry;

    if (!(yield* read(deps, lockedAtom))) return;

    yield* confirm(deps, {
      purpose: "Unlock",
      onConfirmed: openWith(deps, registry),
      onFailed: showNotice(deps, registry, Option.some("NotConfirmed")),
    });
  }).pipe(Effect.withSpan("AppLockModel.unlock"));

const storeProtection = (deps: Parts, isProtected: boolean): Effect.Effect<void, SessionFailure> =>
  Effect.gen(function* () {
    const registry = yield* deps.owner.registry;

    yield* deps.custody.setProtection(isProtected);

    const device = yield* read(deps, deviceAtom);

    yield* deps.owner.writeIfCurrent(
      registry,
      readDeviceAtom,
      Option.some({ ...device, isProtected })
    );
    yield* deps.owner.writeIfCurrent(registry, offerClosedAtom, true);
    yield* refreshWith(deps);
  });

const answerOfferWith = (deps: Parts): ((accepted: boolean) => Effect.Effect<void>) =>
  Effect.fn("AppLockModel.answerOffer")(function* (accepted: boolean) {
    const registry = yield* deps.owner.registry;

    if ((yield* read(deps, screenAtom)) !== "Offer") return;

    yield* clearNotice(deps);

    if (!accepted) {
      yield* abandonPrompt(deps);
      yield* deps.answer.decline;
      yield* deps.owner.writeIfCurrent(registry, offerClosedAtom, true);

      return yield* refreshWith(deps);
    }

    yield* confirm(deps, {
      purpose: "ChangeSetting",
      onConfirmed: Effect.andThen(coverUntilInFront(deps), storeProtection(deps, true)),
      onFailed: showNotice(deps, registry, Option.some("NotConfirmed")),
    });
  });

const setProtectionWith = (deps: Parts): ((enabled: boolean) => Effect.Effect<void>) =>
  Effect.fn("AppLockModel.setProtection")(function* (enabled: boolean) {
    if ((yield* read(deps, screenAtom)) !== "None") return;

    yield* clearNotice(deps);

    yield* confirm(deps, {
      purpose: "ChangeSetting",
      onConfirmed: storeProtection(deps, enabled),
      onFailed: Effect.void,
    });
  });

const logoutWith = (deps: Parts): Effect.Effect<SessionState, SessionFailure> =>
  Effect.gen(function* () {
    const registry = yield* deps.owner.registry;

    yield* clearNotice(deps);

    return yield* deps.owner.logout.pipe(
      Effect.tapError(() => showNotice(deps, registry, Option.some("LogoutFailed"))),
      Effect.tap(refreshWith(deps))
    );
  }).pipe(Effect.withSpan("AppLockModel.logout"));

const arriveAt = (deps: Parts, presence: Presence): Effect.Effect<void> =>
  Effect.gen(function* () {
    const prompting = Option.isSome(yield* Ref.get(deps.prompt));
    const behindLogin = (yield* read(deps, providerSheetOpenAtom)) ? "Login" : "None";

    yield* updateFront(deps, { presence, sheet: prompting ? "Prompt" : behindLogin });
  });

const returnWith = (deps: Parts): Effect.Effect<void> =>
  Effect.gen(function* () {
    yield* lockWhenAwayTooLong(deps);

    if (yield* deps.custody.endAbsence) yield* abandonPrompt(deps);

    yield* arriveAt(deps, "active");
    yield* refreshWith(deps);

    if (!(yield* isInFront(deps))) return;

    if (yield* Ref.getAndSet(deps.owesPrompt, false)) yield* askToUnlock(deps);
  });

const leaveFor = (deps: Parts, presence: Exclude<Presence, "active">): Effect.Effect<void> =>
  Effect.gen(function* () {
    const wasInView = (yield* read(deps, coverAtom)) === "None";

    const showsNotices =
      (yield* Ref.get(deps.inSettings)) || (yield* read(deps, screenAtom)) !== "None";

    yield* arriveAt(deps, presence);

    if (!(yield* read(deps, isAwayAtom))) return;

    yield* deps.custody.startAbsence(lockingAbsence);

    if (wasInView && showsNotices) yield* clearNotice(deps);
  });

const changePresenceWith = (deps: Parts): ((presence: Presence) => Effect.Effect<void>) =>
  Effect.fn("AppLockModel.changePresence")((presence: Presence) =>
    presence === "active" ? returnWith(deps) : leaveFor(deps, presence)
  );

const followRouteWith = (deps: Parts): ((route: AppRoute) => Effect.Effect<void>) =>
  Effect.fn("AppLockModel.followRoute")(function* (route: AppRoute) {
    const inSettings = Predicate.isTagged(route, "ajustes");
    const wasInSettings = yield* Ref.getAndSet(deps.inSettings, inSettings);

    if (inSettings || !wasInSettings) return;

    yield* abandonPrompt(deps);
    yield* clearNotice(deps);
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
    readonly followRoute: (route: AppRoute) => Effect.Effect<void>;
    readonly logout: Effect.Effect<SessionState, SessionFailure>;
  }
>()("@fidy/mobile/features/app-lock/model/AppLockModel") {
  static readonly make = Effect.gen(function* () {
    const deps: Parts = {
      owner: yield* WebSessionOwner,
      custody: yield* BearerCustody,
      biometrics: yield* Biometrics,
      answer: yield* OfferAnswer,
      front: yield* Ref.make(initialFront),
      prompt: yield* Ref.make(Option.none<Prompt>()),
      owesPrompt: yield* Ref.make(false),
      inSettings: yield* Ref.make(false),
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
      followRoute: followRouteWith(deps),
      logout: logoutWith(deps),
    });
  });

  static readonly layer = Layer.effect(this, this.make);
}
