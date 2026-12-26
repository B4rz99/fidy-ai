import {
  Context,
  Effect,
  Exit,
  Fiber,
  FiberHandle,
  Layer,
  Option,
  Predicate,
  Ref,
  Semaphore,
  Stream,
} from "effect";
import { Atom, type AtomRegistry } from "effect/reactivity";
import {
  authenticationAtom,
  providerSheetOpenAtom,
  signedInAtom,
} from "@/features/authentication/model";
import type { DashboardState } from "@/features/dashboard/contract";
import { DashboardModel, dashboardAtom, feedAtom } from "@/features/dashboard/model";
import { QuickRecordModel } from "@/features/quick-record/model";
import { Navigator } from "@/navigation/navigator";
import { type AppRoute, Inicio } from "@/navigation/routes";
import type { SessionFailure, SessionState } from "@/session/contract";
import { BearerCustody } from "@/session/custody";
import { WebSessionOwner, loggingOutAtom, sessionAtom, startedByLoginAtom } from "@/session/owner";
import {
  type AppLockState,
  Biometrics,
  type BiometryKind,
  type ConfirmationPurpose,
  type LockNotice,
  OfferAnswer,
  type Presence,
  type Unconfirmed,
} from "./contract";

type SystemSheet = "None" | "Login" | "Prompt" | "PromptClosing";

type Facts = Readonly<{
  presence: Presence;
  sheet: SystemSheet;
  isProtected: boolean;
  isLocked: boolean;
  isOpening: boolean;
  checkPending: boolean;
  kind: BiometryKind;
  enrolled: Option.Option<boolean>;
  offerClosed: boolean;
  notice: Option.Option<LockNotice>;
}>;

const firstFacts: Facts = {
  presence: "active",
  sheet: "None",
  isProtected: false,
  isLocked: false,
  isOpening: false,
  checkPending: true,
  kind: "fingerprint",
  enrolled: Option.none(),
  offerClosed: false,
  notice: Option.none(),
};

const factsAtom: Atom.Writable<Facts, Partial<Facts>> = Atom.writable(
  () => firstFacts,
  (context, change: Partial<Facts>) => context.setSelf({ ...context.get(factsAtom), ...change })
).pipe(Atom.keepAlive);

const isEnrolled = ({ enrolled }: Facts): boolean => Option.contains(enrolled, true);

const isStillOpening = ({ isOpening, sheet, presence }: Facts): boolean =>
  isOpening || (sheet === "PromptClosing" && presence !== "active");

const canOffer = (facts: Facts): boolean =>
  isEnrolled(facts) && !facts.isProtected && !facts.offerClosed;

const screenAtom = Atom.make((get): AppLockState["screen"] => {
  const facts = get(factsAtom);

  if (facts.isLocked) return "Lock";

  if (isStillOpening(facts)) return "Opening";

  const loggedInThisRun = get(signedInAtom) && get(startedByLoginAtom);

  return loggedInThisRun && canOffer(facts) ? "Offer" : "App";
});

const coveredAtom = Atom.make((get): boolean => {
  const { presence, sheet } = get(factsAtom);

  if (presence !== "inactive" || sheet === "Prompt" || sheet === "PromptClosing") {
    return presence === "background";
  }

  const showsUser =
    Predicate.isTagged(get(sessionAtom), "SignedIn") ||
    Predicate.isTagged(get(authenticationAtom), "RecoveryCode");

  return sheet === "None" || showsUser;
});

const protectionOf = (facts: Facts): AppLockState["protection"] => {
  if (!isEnrolled(facts)) return "Unavailable";

  return facts.isProtected ? "On" : "Off";
};

export const appLockAtom = Atom.make((get): AppLockState => {
  const facts = get(factsAtom);

  return {
    screen: get(screenAtom),
    covered: get(coveredAtom),
    asking: facts.isLocked && facts.checkPending,
    kind: facts.kind,
    protection: protectionOf(facts),
    loggingOut: get(loggingOutAtom),
    ...Option.match(facts.notice, { onNone: () => ({}), onSome: (notice) => ({ notice }) }),
  };
});

type Registry = AtomRegistry.AtomRegistry;

type Deps = Readonly<{
  owner: WebSessionOwner["Service"];
  custody: BearerCustody["Service"];
  biometrics: Biometrics["Service"];
  answer: OfferAnswer["Service"];
  dashboard: DashboardModel["Service"];
  quickRecord: QuickRecordModel["Service"];
  navigator: Navigator["Service"];
  prompt: FiberHandle.FiberHandle<void, Unconfirmed>;
  presence: Ref.Ref<Presence>;
  owesPrompt: Ref.Ref<boolean>;
  lastAttempt: Ref.Ref<number>;
  publishing: Semaphore.Semaphore;
}>;

type OwnFacts = Partial<Omit<Facts, "presence" | "isProtected" | "isLocked">>;

const publishTo = (deps: Deps, registry: Registry, change: OwnFacts): Effect.Effect<void> =>
  Effect.gen(function* () {
    const gate = yield* deps.custody.gate;
    const presence = yield* Ref.get(deps.presence);

    yield* deps.owner.writeIfCurrent(registry, factsAtom, { ...change, ...gate, presence });
  }).pipe(deps.publishing.withPermit);

const publish = (deps: Deps, change: OwnFacts): Effect.Effect<void> =>
  Effect.flatMap(deps.owner.registry, (registry) => publishTo(deps, registry, change));

const read = <A>({ owner }: Deps, atom: Atom.Atom<A>): Effect.Effect<A> =>
  Effect.map(owner.registry, (registry) => registry.get(atom));

const refreshWith = (deps: Deps): Effect.Effect<void> =>
  Effect.gen(function* () {
    const registry = yield* deps.owner.registry;
    const wasEnrolled = registry.get(factsAtom).enrolled;
    const wasSignedIn = registry.get(signedInAtom);

    const { kind, enrolled, declined } = yield* Effect.all({
      kind: deps.biometrics.kind,
      enrolled: deps.biometrics.enrolled,
      declined: deps.answer.declined,
      protection: Effect.ignore(deps.custody.refreshProtection),
    });

    const enrolledLater = enrolled && wasSignedIn && Option.contains(wasEnrolled, false);

    if (declined || enrolledLater) yield* publishTo(deps, registry, { offerClosed: true });

    yield* publishTo(deps, registry, { kind, enrolled: Option.some(enrolled) });
  }).pipe(Effect.withSpan("AppLockModel.refresh"));

type Confirmation = Readonly<{
  purpose: ConfirmationPurpose;
  onConfirmed: Effect.Effect<void>;
  onFailed: Effect.Effect<void>;
}>;

const confirm = (
  { biometrics, prompt }: Deps,
  { purpose, onConfirmed, onFailed }: Confirmation
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const open = yield* FiberHandle.get(prompt);

    const asking = Option.isSome(open)
      ? open.value
      : yield* FiberHandle.run(prompt, biometrics.confirm(purpose));

    const answer = yield* Fiber.await(asking);

    if (Exit.hasInterrupts(answer)) return;

    yield* answer;
    yield* onConfirmed;
  }).pipe(
    Effect.catchTag("Unconfirmed", ({ reason }) => (reason === "Failed" ? onFailed : Effect.void))
  );

const notConfirmed: OwnFacts = { notice: Option.some("NotConfirmed") };

type Attempt = Readonly<{
  publish: (change: OwnFacts) => Effect.Effect<void>;
}>;

const newAttempt = (deps: Deps, registry: Registry): Effect.Effect<Attempt> =>
  Effect.gen(function* () {
    const attempt = yield* Ref.updateAndGet(deps.lastAttempt, (last) => last + 1);

    yield* publishTo(deps, registry, { checkPending: true, isOpening: false });

    return {
      publish: (change) =>
        deps.lastAttempt.pipe(
          Ref.get,
          Effect.flatMap((last) =>
            last === attempt ? publishTo(deps, registry, change) : Effect.void
          )
        ),
    };
  });

const hasSummary = (state: DashboardState): boolean =>
  Predicate.isTagged(state, "Ready") ||
  (Predicate.isTagged(state, "Loading") && Option.isSome(state.previous));

const isInicioLoaded = (registry: Registry): boolean =>
  Predicate.isTagged(registry.get(sessionAtom), "SignedIn") &&
  hasSummary(registry.get(dashboardAtom)) &&
  Predicate.isTagged(registry.get(feedAtom), "Ready");

const afterPassing = (
  deps: Deps,
  registry: Registry,
  { attempt, step }: Readonly<{ attempt: Attempt; step: Effect.Effect<boolean> }>
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const isLoaded = isInicioLoaded(yield* deps.owner.registry);

    yield* attempt.publish({ sheet: "PromptClosing", isOpening: !isLoaded });

    const opensInicio = yield* step;

    if (opensInicio && !isLoaded) {
      const session = yield* deps.owner.state;

      yield* Predicate.isTagged(session, "UserUnavailable")
        ? deps.dashboard.ensureLoaded
        : deps.dashboard.reload;
    }
  }).pipe(
    Effect.ensuring(
      deps.presence.pipe(
        Ref.get,
        Effect.flatMap((presence) =>
          attempt.publish(
            presence === "active" ? { isOpening: false, sheet: "None" } : { isOpening: false }
          )
        )
      )
    )
  );

const passWith = (deps: Deps, registry: Registry): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const hasSession = yield* deps.custody.pass;

    yield* deps.dashboard.clearFocus;
    yield* deps.quickRecord.openDetail(Option.none());
    yield* publishTo(deps, registry, {});
    yield* deps.quickRecord.resume;
    yield* deps.navigator.observe(Inicio.make({}));

    if (!hasSession) yield* deps.owner.endIfCurrent(registry);

    return hasSession;
  }).pipe(Effect.catch(() => Effect.as(publishTo(deps, registry, notConfirmed), false)));

const unlockWith = (deps: Deps): Effect.Effect<void> =>
  Effect.gen(function* () {
    const registry = yield* deps.owner.registry;

    if (!registry.get(factsAtom).isLocked) {
      return yield* publishTo(deps, registry, { checkPending: false });
    }

    yield* Ref.set(deps.owesPrompt, false);

    const attempt = yield* newAttempt(deps, registry);

    yield* confirm(deps, {
      purpose: "Unlock",
      onConfirmed: afterPassing(deps, registry, { attempt, step: passWith(deps, registry) }),
      onFailed: publishTo(deps, registry, notConfirmed),
    }).pipe(Effect.ensuring(attempt.publish({ checkPending: false })));
  }).pipe(Effect.withSpan("AppLockModel.unlock"));

const setProtectionWith = (deps: Deps): ((enabled: boolean) => Effect.Effect<void>) =>
  Effect.fn("AppLockModel.setProtection")(function* (enabled: boolean) {
    const registry = yield* deps.owner.registry;
    const screen = registry.get(screenAtom);

    if (screen === "Lock" || screen === "Opening") return;

    if (Option.isSome(yield* FiberHandle.get(deps.prompt))) return;

    yield* publishTo(deps, registry, { notice: Option.none() });

    const onFailed = screen === "Offer" ? publishTo(deps, registry, notConfirmed) : Effect.void;

    const store = deps.custody.setProtection(enabled).pipe(
      Effect.andThen(publishTo(deps, registry, { offerClosed: true })),
      Effect.as(true),
      Effect.catch(() => Effect.as(onFailed, false))
    );

    const attempt = yield* newAttempt(deps, registry);

    yield* confirm(deps, {
      purpose: "ChangeSetting",
      onConfirmed:
        screen === "Offer"
          ? afterPassing(deps, registry, { attempt, step: store })
          : Effect.asVoid(store),
      onFailed,
    });
  });

const declineOfferWith = (deps: Deps): Effect.Effect<void> =>
  Effect.gen(function* () {
    if ((yield* read(deps, screenAtom)) !== "Offer") return;

    yield* FiberHandle.clear(deps.prompt);
    yield* deps.answer.decline;
    yield* publish(deps, { offerClosed: true, notice: Option.none() });
  }).pipe(Effect.withSpan("AppLockModel.declineOffer"));

const logoutWith = (deps: Deps): Effect.Effect<SessionState, SessionFailure> =>
  Effect.gen(function* () {
    const registry = yield* deps.owner.registry;

    yield* publishTo(deps, registry, { notice: Option.none() });

    return yield* deps.owner.logout.pipe(
      Effect.tapError(() => publishTo(deps, registry, { notice: Option.some("LogoutFailed") })),
      Effect.tap(refreshWith(deps))
    );
  }).pipe(Effect.withSpan("AppLockModel.logout"));

const comeBackWith = (deps: Deps): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (yield* deps.custody.comeBack) {
      yield* Ref.set(deps.owesPrompt, true);
      yield* Option.isSome(yield* FiberHandle.get(deps.prompt))
        ? publish(deps, { checkPending: true })
        : newAttempt(deps, yield* deps.owner.registry);
    }

    yield* publish(deps, { sheet: "None" });
    yield* refreshWith(deps);
    yield* deps.quickRecord.resume;

    if ((yield* Ref.get(deps.presence)) !== "active") return;

    if (yield* Ref.get(deps.owesPrompt)) yield* unlockWith(deps);
  });

const isNoticeInView = (deps: Deps): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    if (yield* read(deps, coveredAtom)) return false;

    const isInSettings = Predicate.isTagged(yield* deps.navigator.current, "ajustes");

    return isInSettings || (yield* read(deps, screenAtom)) !== "App";
  });

const leaveWith = (deps: Deps): Effect.Effect<void> =>
  Effect.gen(function* () {
    const behindPrompt = Option.isSome(yield* FiberHandle.get(deps.prompt));
    const behindLogin = (yield* read(deps, providerSheetOpenAtom)) ? "Login" : "None";

    if (!behindPrompt && (yield* isNoticeInView(deps))) {
      yield* publish(deps, { notice: Option.none() });
    }

    yield* deps.custody.leave;
    yield* publish(deps, { sheet: behindPrompt ? "Prompt" : behindLogin });
  });

const changePresenceWith = (deps: Deps): ((presence: Presence) => Effect.Effect<void>) =>
  Effect.fn("AppLockModel.changePresence")(function* (presence: Presence) {
    const previous = yield* Ref.getAndSet(deps.presence, presence);

    if (previous === "background") yield* deps.quickRecord.revealFailures;

    if (presence === "active") return yield* comeBackWith(deps);

    yield* leaveWith(deps);

    if (presence === "background") yield* FiberHandle.clear(deps.prompt);
  });

export class AppLockModel extends Context.Service<
  AppLockModel,
  {
    readonly state: Effect.Effect<AppLockState>;
    readonly refresh: Effect.Effect<void>;
    readonly unlock: Effect.Effect<void>;
    readonly declineOffer: Effect.Effect<void>;
    readonly setProtection: (enabled: boolean) => Effect.Effect<void>;
    readonly changePresence: (presence: Presence) => Effect.Effect<void>;
    readonly followRoute: (route: AppRoute) => Effect.Effect<void>;
    readonly logout: Effect.Effect<SessionState, SessionFailure>;
  }
>()("@fidy/mobile/features/app-lock/model/AppLockModel") {
  static readonly make = Effect.gen(function* () {
    const deps: Deps = {
      owner: yield* WebSessionOwner,
      custody: yield* BearerCustody,
      biometrics: yield* Biometrics,
      answer: yield* OfferAnswer,
      dashboard: yield* DashboardModel,
      quickRecord: yield* QuickRecordModel,
      navigator: yield* Navigator,
      prompt: yield* FiberHandle.make<void, Unconfirmed>(),
      presence: yield* Ref.make<Presence>("active"),
      owesPrompt: yield* Ref.make(true),
      lastAttempt: yield* Ref.make(0),
      publishing: yield* Semaphore.make(1),
    };

    yield* deps.owner.registries.pipe(
      Stream.runForEach(() => refreshWith(deps)),
      Effect.forkScoped
    );

    return AppLockModel.of({
      state: read(deps, appLockAtom),
      refresh: refreshWith(deps),
      unlock: Effect.andThen(publish(deps, { notice: Option.none() }), unlockWith(deps)),
      declineOffer: declineOfferWith(deps),
      setProtection: setProtectionWith(deps),
      changePresence: changePresenceWith(deps),
      followRoute: Effect.fn("AppLockModel.followRoute")((route) =>
        Predicate.isTagged(route, "ajustes") ? Effect.void : FiberHandle.clear(deps.prompt)
      ),
      logout: logoutWith(deps),
    });
  });

  static readonly layer = Layer.effect(this, this.make);
}
