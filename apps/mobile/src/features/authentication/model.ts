import { AppLoginApi, type BackupRecoveryCode, browserLoginApprovalUrl } from "@fidy/server/client";
import {
  Context,
  DateTime,
  Effect,
  Fiber,
  FiberHandle,
  Layer,
  Option,
  Predicate,
  type Redacted,
  Ref,
  Schedule,
  Stream,
} from "effect";
import { HttpApiClient } from "effect/http-api";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";
import type { SessionFailure } from "@/session/contract";
import type { AppLoginClient, RefusalPolicy } from "@/session/pairing";
import {
  ApiOrigin,
  type PairingApprover,
  WebSessionOwner,
  sessionAtom,
  sessionEndedAtom,
  startedByLoginAtom,
} from "@/session/owner";
import { failureDiagnostic } from "@/transport/diagnostics";
import { BearerTransport } from "@/transport/http";
import {
  type AuthenticationNotice,
  type AuthenticationState,
  Cancelled,
  type Choosing,
  ChoosingSignup,
  CodeExpired,
  CodeRefused,
  type ConsentDisclosure,
  DisclosureFailed,
  DisclosureLoading,
  DisclosureReady,
  type DisclosureState,
  ExternalPage,
  type Intent,
  type Provider,
  type ProviderSurfaces,
  RecoveryClipboard,
  RecoveryCode,
  Refused,
  SessionEnded,
  StartingWhatsApp,
  Unavailable,
  Uncertain,
  Waiting,
  WaitingForWhatsApp,
  choosingLogin,
  loginChoice,
  recoveryCodeShown,
  webRecoveryUrl,
} from "./contract";
import { approveWithProvider } from "./provider";
import { type WhatsApp, validityLeft } from "./whatsapp";

export const authenticationAtom = Atom.make<AuthenticationState>(choosingLogin).pipe(
  Atom.keepAlive
);

export const providerSheetOpenAtom = Atom.make(false).pipe(Atom.keepAlive);

export const recoveryCodeAtom = Atom.make(
  Option.none<Redacted.Redacted<BackupRecoveryCode>>()
).pipe(Atom.keepAlive);

export const authenticationViewAtom = Atom.make((get): AuthenticationState => {
  const state = get(authenticationAtom);

  return Predicate.isTagged(state, "Choosing") &&
    state.notice === undefined &&
    get(sessionEndedAtom)
    ? { ...state, notice: SessionEnded.make({}) }
    : state;
});

export const signedInAtom = Atom.make(
  (get): boolean =>
    Predicate.isTagged(get(sessionAtom), "SignedIn") &&
    !Predicate.isTagged(get(authenticationAtom), "RecoveryCode")
);

export const loggedInThisRunAtom = Atom.make(
  (get): boolean => get(signedInAtom) && get(startedByLoginAtom)
);

const currentInstantAtom = Atom.make(
  Stream.fromEffectSchedule(DateTime.now, Schedule.fixed("1 second"))
);

export const codeValidityAtom = Atom.make((get): Option.Option<string> => {
  const state = get(authenticationAtom);

  return Predicate.isTagged(state, "WaitingForWhatsApp")
    ? get(currentInstantAtom).pipe(
        AsyncResult.value,
        Option.map((now) => validityLeft({ expiresAt: state.expiresAt, now }))
      )
    : Option.none();
});

const unavailableNotice: Option.Option<AuthenticationNotice> = Option.some(Unavailable.make({}));

const refusedNotice: Option.Option<AuthenticationNotice> = Option.some(Refused.make({}));

type Notices = Readonly<Record<SessionFailure["reason"], Option.Option<AuthenticationNotice>>>;

const providerNotices = (provider: Provider): Notices => ({
  ApprovalCancelled: Option.some(Cancelled.make({})),
  ApprovalUncertain: Option.some(Uncertain.make({ provider })),
  ApprovalRefused: refusedNotice,
  PairingRefused: refusedNotice,
  RefusedAfterLostAnswer: unavailableNotice,
  AlreadySignedIn: Option.none(),
  PairingExpired: unavailableNotice,
  SignedOut: unavailableNotice,
  Unavailable: unavailableNotice,
});

const codeRefusedNotice: Option.Option<AuthenticationNotice> = Option.some(CodeRefused.make({}));

const whatsAppNotices: Notices = {
  ApprovalCancelled: Option.none(),
  ApprovalUncertain: unavailableNotice,
  ApprovalRefused: codeRefusedNotice,
  PairingRefused: codeRefusedNotice,
  RefusedAfterLostAnswer: codeRefusedNotice,
  AlreadySignedIn: Option.none(),
  PairingExpired: Option.some(CodeExpired.make({})),
  SignedOut: unavailableNotice,
  Unavailable: unavailableNotice,
};

type Owner = WebSessionOwner["Service"];

type Attempt =
  | Readonly<{ intent: "login" }>
  | Readonly<{ intent: "signup"; consentRevision: string; disclosure: ConsentDisclosure }>;

type Dependencies = Readonly<{
  owner: Owner;
  client: AppLoginClient;
  apiOrigin: string;
}>;

const updateState = (
  owner: Owner,
  registry: AtomRegistry.AtomRegistry,
  change: (state: AuthenticationState) => AuthenticationState
): Effect.Effect<void> =>
  Effect.suspend(() =>
    owner.writeIfCurrent(registry, authenticationAtom, change(registry.get(authenticationAtom)))
  );

const updateChoosing = (owner: Owner, change: (state: Choosing) => Choosing): Effect.Effect<void> =>
  Effect.flatMap(owner.registry, (registry) =>
    updateState(owner, registry, (state) =>
      Predicate.isTagged(state, "Choosing") ? change(state) : state
    )
  );

const disclosureOf = ({ client }: Dependencies): Effect.Effect<DisclosureState> =>
  client.appProviderAuthentication.disclosure().pipe(
    Effect.map(({ revision, text, policy }) =>
      DisclosureReady.make({
        disclosure: { revision, text, policyUrl: policy.publicUrl },
        accepted: false,
      })
    ),
    Effect.tapError((cause) =>
      Effect.logWarning("The signup Consent did not load", failureDiagnostic(cause))
    ),
    Effect.orElseSucceed(() => DisclosureFailed.make({}))
  );

const loadDisclosureWith = (dependencies: Dependencies): Effect.Effect<void> =>
  Effect.gen(function* () {
    const { owner } = dependencies;
    const registry = yield* owner.registry;

    const setDisclosure = (disclosure: DisclosureState): Effect.Effect<void> =>
      updateState(owner, registry, (state) =>
        Predicate.isTagged(state, "Choosing") && state.intent === "signup"
          ? ChoosingSignup.make({ ...state, disclosure })
          : state
      );

    yield* setDisclosure(DisclosureLoading.make({}));
    yield* setDisclosure(yield* disclosureOf(dependencies));
  }).pipe(Effect.withSpan("AuthenticationModel.loadDisclosure"));

const restartChoosing = (
  attempt: Attempt,
  notice: Option.Option<AuthenticationNotice>
): Choosing => {
  const shown = Option.match(notice, {
    onNone: () => ({}),
    onSome: (value) => ({ notice: value }),
  });

  return attempt.intent === "login"
    ? { ...loginChoice, ...shown }
    : ChoosingSignup.make({
        intent: "signup",
        disclosure: DisclosureReady.make({ disclosure: attempt.disclosure, accepted: true }),
        ...shown,
      });
};

type SignInView = Readonly<{
  registry: AtomRegistry.AtomRegistry;
  replace: (next: AuthenticationState) => Effect.Effect<void>;
}>;

type SignIn = Readonly<{
  attempt: Attempt;
  notices: Notices;
  waiting: typeof Waiting.Type | typeof StartingWhatsApp.Type;
  approverWith: (view: SignInView) => PairingApprover;
  onRefusal: RefusalPolicy;
}>;

const signInWith = Effect.fnUntraced(function* (
  owner: Owner,
  registry: AtomRegistry.AtomRegistry,
  { attempt, notices, waiting, approverWith, onRefusal }: SignIn
): Effect.fn.Return<void> {
  const shown = yield* Ref.make<AuthenticationState>(waiting);

  const replace = (next: AuthenticationState): Effect.Effect<void> =>
    shown.pipe(
      Ref.getAndSet(next),
      Effect.flatMap((own) =>
        updateState(owner, registry, (state) => (state === own ? next : state))
      )
    );

  yield* owner.login(approverWith({ registry, replace }), onRefusal).pipe(
    Effect.andThen(replace(choosingLogin)),
    Effect.catch(({ reason }) => replace(restartChoosing(attempt, notices[reason]))),
    Effect.onInterrupt(() => replace(restartChoosing(attempt, notices.ApprovalCancelled))),
    Effect.withSpan("AuthenticationModel.signIn")
  );
});

const attemptOf = (state: Choosing): Option.Option<Attempt> => {
  if (state.intent === "login") return Option.some({ intent: "login" });

  const { disclosure } = state;

  return Predicate.isTagged(disclosure, "Ready") && disclosure.accepted
    ? Option.some({
        intent: "signup",
        consentRevision: disclosure.disclosure.revision,
        disclosure: disclosure.disclosure,
      })
    : Option.none();
};

const resumedOrFailed = (
  owner: Owner,
  registry: AtomRegistry.AtomRegistry,
  { attempt, notices }: SignIn
): Effect.Effect<boolean> =>
  owner.resume.pipe(
    Effect.map(Option.isSome),
    Effect.catch(({ reason }) =>
      updateState(owner, registry, () => restartChoosing(attempt, notices[reason])).pipe(
        Effect.as(true)
      )
    )
  );

type Attempts = FiberHandle.FiberHandle<void, never>;

const startSignIn = Effect.fnUntraced(function* (
  owner: Owner,
  attempts: Attempts,
  signIn: SignIn
): Effect.fn.Return<void> {
  yield* FiberHandle.clear(attempts);

  if (yield* resumedOrFailed(owner, yield* owner.registry, signIn)) return;

  const registry = yield* owner.registry;

  if (!Predicate.isTagged(registry.get(authenticationAtom), "Choosing")) return;

  yield* owner.writeIfCurrent(registry, authenticationAtom, signIn.waiting);
  yield* owner.writeIfCurrent(registry, sessionEndedAtom, false);

  const fiber = yield* FiberHandle.run(attempts)(signInWith(owner, registry, signIn));

  yield* Fiber.await(fiber);
});

const reportedSurfaces = (
  owner: Owner,
  registry: AtomRegistry.AtomRegistry,
  { sheet, apple }: ProviderSurfaces
): ProviderSurfaces => {
  const reported = <A, E>(open: Effect.Effect<A, E>): Effect.Effect<A, E> =>
    owner
      .writeIfCurrent(registry, providerSheetOpenAtom, true)
      .pipe(
        Effect.andThen(open),
        Effect.ensuring(owner.writeIfCurrent(registry, providerSheetOpenAtom, false))
      );

  return {
    sheet: { open: (url) => reported(sheet.open(url)) },
    apple: { signIn: (nonce) => reported(apple.signIn(nonce)) },
  };
};

const continueWithProvider = (
  { owner, client, apiOrigin }: Dependencies,
  attempts: Attempts
): ((provider: Provider, surfaces: ProviderSurfaces) => Effect.Effect<void>) =>
  Effect.fn("AuthenticationModel.continueWith")(function* (
    provider: Provider,
    surfaces: ProviderSurfaces
  ) {
    const current = (yield* owner.registry).get(authenticationAtom);

    if (!Predicate.isTagged(current, "Choosing")) return;

    const chosen = attemptOf(current);

    if (Option.isNone(chosen)) return;

    const attempt = chosen.value;

    const showRecoveryCode =
      (registry: AtomRegistry.AtomRegistry) =>
      (code: Redacted.Redacted<BackupRecoveryCode>): Effect.Effect<void> =>
        Effect.andThen(
          owner.writeIfCurrent(registry, recoveryCodeAtom, Option.some(code)),
          owner.writeIfCurrent(registry, authenticationAtom, recoveryCodeShown)
        );

    const approverWith =
      ({ registry }: SignInView): PairingApprover =>
      (pairing) =>
        approveWithProvider(
          {
            client,
            apiOrigin,
            surfaces: reportedSurfaces(owner, registry, surfaces),
            provider,
            ...attempt,
          },
          pairing
        ).pipe(
          Effect.flatMap(
            Option.match({ onNone: () => Effect.void, onSome: showRecoveryCode(registry) })
          )
        );

    yield* startSignIn(owner, attempts, {
      attempt,
      notices: providerNotices(provider),
      waiting: Waiting.make({ provider, intent: attempt.intent }),
      approverWith,
      onRefusal: "final",
    });
  });

const openWhatsApp = (
  whatsapp: WhatsApp["Service"],
  { publicCode }: Pick<WaitingForWhatsApp, "publicCode">
): Effect.Effect<void> =>
  whatsapp.open(browserLoginApprovalUrl(publicCode)).pipe(Effect.catch(logOpenFailure("WhatsApp")));

const continueWithWhatsAppWith = (
  owner: Owner,
  attempts: Attempts
): ((whatsapp: WhatsApp["Service"]) => Effect.Effect<void>) =>
  Effect.fn("AuthenticationModel.continueWithWhatsApp")(function* (whatsapp: WhatsApp["Service"]) {
    const current = (yield* owner.registry).get(authenticationAtom);

    if (!Predicate.isTagged(current, "Choosing") || current.intent !== "login") return;

    const approverWith =
      ({ replace }: SignInView): PairingApprover =>
      ({ publicCode, confirmationNumber, expiresAt }) =>
        Effect.andThen(
          replace(WaitingForWhatsApp.make({ publicCode, confirmationNumber, expiresAt })),
          openWhatsApp(whatsapp, { publicCode })
        );

    yield* startSignIn(owner, attempts, {
      attempt: { intent: "login" },
      notices: whatsAppNotices,
      waiting: StartingWhatsApp.make({}),
      approverWith,
      onRefusal: "askAgain",
    });
  });

const reopenWhatsAppWith =
  (owner: Owner) =>
  (whatsapp: WhatsApp["Service"]): Effect.Effect<void> =>
    Effect.gen(function* () {
      const state = (yield* owner.registry).get(authenticationAtom);

      if (Predicate.isTagged(state, "WaitingForWhatsApp")) yield* openWhatsApp(whatsapp, state);
    }).pipe(Effect.withSpan("AuthenticationModel.reopenWhatsApp"));

const chooseIntentWith = (dependencies: Dependencies): ((intent: Intent) => Effect.Effect<void>) =>
  Effect.fn("AuthenticationModel.chooseIntent")(function* (intent: Intent) {
    const { owner } = dependencies;
    const registry = yield* owner.registry;
    const current = registry.get(authenticationAtom);

    if (!Predicate.isTagged(current, "Choosing")) return;

    yield* owner.writeIfCurrent(registry, sessionEndedAtom, false);
    yield* updateState(owner, registry, () =>
      intent === "login"
        ? loginChoice
        : ChoosingSignup.make({ intent: "signup", disclosure: DisclosureLoading.make({}) })
    );

    if (intent === "signup") yield* loadDisclosureWith(dependencies);
  });

const acknowledgeWith = (owner: Owner): Effect.Effect<void> =>
  Effect.gen(function* () {
    const registry = yield* owner.registry;

    yield* owner.writeIfCurrent(registry, recoveryCodeAtom, Option.none());
    yield* updateState(owner, registry, (state) =>
      Predicate.isTagged(state, "RecoveryCode") ? choosingLogin : state
    );
  }).pipe(Effect.withSpan("AuthenticationModel.acknowledgeRecoveryCode"));

const logOpenFailure =
  (page: string) =>
  (failure: unknown): Effect.Effect<void> =>
    Effect.logWarning(`${page} did not open`, failureDiagnostic(failure));

const openPolicyWith = (owner: Owner, pages: ExternalPage["Service"]): Effect.Effect<void> =>
  Effect.gen(function* () {
    const registry = yield* owner.registry;
    const state = registry.get(authenticationAtom);

    if (
      !Predicate.isTagged(state, "Choosing") ||
      state.intent !== "signup" ||
      !Predicate.isTagged(state.disclosure, "Ready")
    ) {
      return;
    }

    yield* pages
      .open(state.disclosure.disclosure.policyUrl)
      .pipe(Effect.catch(logOpenFailure("The privacy policy")));
  }).pipe(Effect.withSpan("AuthenticationModel.openPolicy"));

const copyRecoveryCodeWith = (
  owner: Owner,
  clipboard: RecoveryClipboard["Service"]
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const registry = yield* owner.registry;
    const code = registry.get(recoveryCodeAtom);

    if (Option.isNone(code)) return;

    const copied = yield* clipboard.copy(code.value).pipe(
      Effect.as(RecoveryCode.make({ copy: "Copied" })),
      Effect.catch((failure) =>
        Effect.logWarning("The recovery code was not copied", failureDiagnostic(failure)).pipe(
          Effect.as(RecoveryCode.make({ copy: "Failed" }))
        )
      )
    );

    yield* updateState(owner, registry, (state) =>
      Predicate.isTagged(state, "RecoveryCode") ? copied : state
    );
  }).pipe(Effect.withSpan("AuthenticationModel.copyRecoveryCode"));

export class AuthenticationModel extends Context.Service<
  AuthenticationModel,
  {
    readonly state: Effect.Effect<AuthenticationState>;
    readonly recoveryCode: Effect.Effect<Option.Option<Redacted.Redacted<BackupRecoveryCode>>>;
    readonly chooseIntent: (intent: Intent) => Effect.Effect<void>;
    readonly acceptConsent: (accepted: boolean) => Effect.Effect<void>;
    readonly loadDisclosure: Effect.Effect<void>;
    readonly continueWith: (provider: Provider, surfaces: ProviderSurfaces) => Effect.Effect<void>;
    readonly continueWithWhatsApp: (whatsapp: WhatsApp["Service"]) => Effect.Effect<void>;
    readonly reopenWhatsApp: (whatsapp: WhatsApp["Service"]) => Effect.Effect<void>;
    readonly cancel: Effect.Effect<void>;
    readonly acknowledgeRecoveryCode: Effect.Effect<void>;
    readonly openPolicy: Effect.Effect<void>;
    readonly openRecovery: Effect.Effect<void>;
    readonly copyRecoveryCode: Effect.Effect<void>;
  }
>()("@fidy/mobile/features/authentication/model/AuthenticationModel") {
  static readonly make = Effect.gen(function* () {
    const owner = yield* WebSessionOwner;
    const apiOrigin = yield* ApiOrigin;
    const transport = yield* BearerTransport;
    const attempts = yield* FiberHandle.make<void, never>();
    const pages = yield* ExternalPage;
    const clipboard = yield* RecoveryClipboard;

    const client = yield* HttpApiClient.makeWith(AppLoginApi, {
      httpClient: transport.anonymous,
      baseUrl: apiOrigin,
    });

    const dependencies: Dependencies = { owner, client, apiOrigin };

    const read = <A>(atom: Atom.Atom<A>): Effect.Effect<A> =>
      Effect.map(owner.registry, (registry) => registry.get(atom));

    return AuthenticationModel.of({
      state: read(authenticationViewAtom),
      recoveryCode: read(recoveryCodeAtom),
      chooseIntent: chooseIntentWith(dependencies),
      acceptConsent: (accepted) =>
        updateChoosing(owner, (state) =>
          state.intent === "signup" && Predicate.isTagged(state.disclosure, "Ready")
            ? ChoosingSignup.make({
                ...state,
                disclosure: DisclosureReady.make({ ...state.disclosure, accepted }),
              })
            : state
        ).pipe(Effect.withSpan("AuthenticationModel.acceptConsent")),
      loadDisclosure: loadDisclosureWith(dependencies),
      continueWith: continueWithProvider(dependencies, attempts),
      continueWithWhatsApp: continueWithWhatsAppWith(owner, attempts),
      reopenWhatsApp: reopenWhatsAppWith(owner),
      cancel: FiberHandle.clear(attempts).pipe(Effect.withSpan("AuthenticationModel.cancel")),
      acknowledgeRecoveryCode: acknowledgeWith(owner),
      openPolicy: openPolicyWith(owner, pages),
      openRecovery: pages
        .open(webRecoveryUrl)
        .pipe(
          Effect.catch(logOpenFailure("Web recovery")),
          Effect.withSpan("AuthenticationModel.openRecovery")
        ),
      copyRecoveryCode: copyRecoveryCodeWith(owner, clipboard),
    });
  });

  static readonly layer = Layer.effect(this, this.make);
}
