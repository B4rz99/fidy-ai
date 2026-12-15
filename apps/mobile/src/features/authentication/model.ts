import { AppLoginApi, type BackupRecoveryCode } from "@fidy/server/client";
import {
  Context,
  Effect,
  Fiber,
  FiberHandle,
  Layer,
  Option,
  Predicate,
  type Redacted,
} from "effect";
import { HttpApiClient } from "effect/http-api";
import { Atom, type AtomRegistry } from "effect/reactivity";
import type { SessionFailure } from "@/session/contract";
import type { AppLoginClient } from "@/session/pairing";
import { ApiOrigin, WebSessionOwner, sessionAtom, sessionEndedAtom } from "@/session/owner";
import { failureDiagnostic } from "@/transport/diagnostics";
import { BearerTransport } from "@/transport/http";
import { retryLimited } from "@/transport/limits";
import {
  type AuthenticationNotice,
  type AuthenticationState,
  Cancelled,
  type Choosing,
  ChoosingSignup,
  type ConsentDisclosure,
  DisclosureFailed,
  DisclosureLoading,
  DisclosureReady,
  type DisclosureState,
  ExternalPage,
  type Intent,
  type Provider,
  type ProviderSheet,
  RecoveryClipboard,
  RecoveryCode,
  Refused,
  SessionEnded,
  Unavailable,
  Uncertain,
  Waiting,
  choosingLogin,
  loginChoice,
  recoveryCodeShown,
  webRecoveryUrl,
} from "./contract";
import { approveWithProvider } from "./provider";

export const authenticationAtom = Atom.make<AuthenticationState>(choosingLogin).pipe(
  Atom.keepAlive
);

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

const unavailableNotice = (): Option.Option<AuthenticationNotice> =>
  Option.some(Unavailable.make({}));

const refusedNotice = (): Option.Option<AuthenticationNotice> => Option.some(Refused.make({}));

const notices: Readonly<
  Record<SessionFailure["reason"], (provider: Provider) => Option.Option<AuthenticationNotice>>
> = {
  ApprovalCancelled: () => Option.some(Cancelled.make({})),
  ApprovalUncertain: (provider) => Option.some(Uncertain.make({ provider })),
  ApprovalRefused: refusedNotice,
  PairingRefused: refusedNotice,
  AlreadySignedIn: () => Option.none(),
  PairingExpired: unavailableNotice,
  SignedOut: unavailableNotice,
  Unavailable: unavailableNotice,
};

const noticeFor = (
  failure: SessionFailure,
  provider: Provider
): Option.Option<AuthenticationNotice> => notices[failure.reason](provider);

type Owner = WebSessionOwner["Service"];

type Attempt = Readonly<{ provider: Provider }> &
  (
    | Readonly<{ intent: "login" }>
    | Readonly<{ intent: "signup"; consentRevision: string; disclosure: ConsentDisclosure }>
  );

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
    retryLimited,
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

type SignIn = Readonly<{
  registry: AtomRegistry.AtomRegistry;
  attempt: Attempt;
  sheet: ProviderSheet["Service"];
}>;

const signInWith = (
  { owner, client, apiOrigin }: Dependencies,
  { registry, attempt, sheet }: SignIn
): Effect.Effect<void> => {
  const showRecoveryCode = (code: Redacted.Redacted<BackupRecoveryCode>): Effect.Effect<void> =>
    Effect.andThen(
      owner.writeIfCurrent(registry, recoveryCodeAtom, Option.some(code)),
      owner.writeIfCurrent(registry, authenticationAtom, recoveryCodeShown)
    );

  const approve = (
    pairing: Parameters<typeof approveWithProvider>[1]
  ): Effect.Effect<void, SessionFailure> =>
    approveWithProvider({ client, apiOrigin, sheet, ...attempt }, pairing).pipe(
      Effect.flatMap(Option.match({ onNone: () => Effect.void, onSome: showRecoveryCode }))
    );

  const settle = (next: (state: Waiting) => AuthenticationState): Effect.Effect<void> =>
    updateState(owner, registry, (state) =>
      Predicate.isTagged(state, "Waiting") ? next(state) : state
    );

  return owner.login(approve).pipe(
    Effect.andThen(settle(() => choosingLogin)),
    Effect.catch((failure) =>
      settle(() => restartChoosing(attempt, noticeFor(failure, attempt.provider)))
    ),
    Effect.onInterrupt(() =>
      settle(() => restartChoosing(attempt, Option.some(Cancelled.make({}))))
    ),
    Effect.asVoid,
    Effect.withSpan("AuthenticationModel.signIn")
  );
};

type Waiting = typeof Waiting.Type;

const attemptOf = (state: Choosing, provider: Provider): Option.Option<Attempt> => {
  if (state.intent === "login") return Option.some({ intent: "login", provider });

  const { disclosure } = state;

  return Predicate.isTagged(disclosure, "Ready") && disclosure.accepted
    ? Option.some({
        intent: "signup",
        provider,
        consentRevision: disclosure.disclosure.revision,
        disclosure: disclosure.disclosure,
      })
    : Option.none();
};

const resumedOrFailed = (
  { owner }: Dependencies,
  registry: AtomRegistry.AtomRegistry,
  attempt: Attempt
): Effect.Effect<boolean> =>
  owner.resume.pipe(
    Effect.map(Option.isSome),
    Effect.catch((failure) =>
      updateState(owner, registry, () =>
        restartChoosing(attempt, noticeFor(failure, attempt.provider))
      ).pipe(Effect.as(true))
    )
  );

const continueWithProvider = (
  dependencies: Dependencies,
  attempts: FiberHandle.FiberHandle<void, never>
): ((provider: Provider, sheet: ProviderSheet["Service"]) => Effect.Effect<void>) =>
  Effect.fn("AuthenticationModel.continueWith")(function* (
    provider: Provider,
    sheet: ProviderSheet["Service"]
  ) {
    const { owner } = dependencies;
    const chosenIn = yield* owner.registry;
    const current = chosenIn.get(authenticationAtom);

    if (!Predicate.isTagged(current, "Choosing")) return;

    const chosen = attemptOf(current, provider);

    if (Option.isNone(chosen)) return;

    const attempt = chosen.value;

    if (yield* resumedOrFailed(dependencies, chosenIn, attempt)) return;

    const registry = yield* owner.registry;

    yield* owner.writeIfCurrent(registry, sessionEndedAtom, false);
    yield* owner.writeIfCurrent(
      registry,
      authenticationAtom,
      Waiting.make({ provider, intent: attempt.intent })
    );

    const fiber = yield* FiberHandle.run(attempts)(
      signInWith(dependencies, { registry, attempt, sheet })
    );

    yield* Fiber.await(fiber);
  });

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
    readonly continueWith: (
      provider: Provider,
      sheet: ProviderSheet["Service"]
    ) => Effect.Effect<void>;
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
