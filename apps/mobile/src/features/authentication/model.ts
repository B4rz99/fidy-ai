import { AppLoginApi } from "@fidy/server/client";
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
import type { SessionFailure } from "../../session/contract";
import type { AppLoginClient } from "../../session/pairing";
import { ApiOrigin, WebSessionOwner, sessionAtom, sessionEndedAtom } from "../../session/owner";
import { failureDiagnostic } from "../../transport/diagnostics";
import { BearerTransport } from "../../transport/http";
import { retryLimited } from "../../transport/limits";
import {
  type AuthenticationState,
  Cancelled,
  Choosing,
  DisclosureFailed,
  DisclosureLoading,
  DisclosureReady,
  type Intent,
  type Notice,
  type Provider,
  type ProviderSheet,
  RecoveryCode,
  Refused,
  SessionEnded,
  Unavailable,
  Uncertain,
  Waiting,
  choosingLogin,
} from "./contract";
import { approveWithProvider } from "./provider";

export const authenticationAtom = Atom.make<AuthenticationState>(choosingLogin).pipe(
  Atom.keepAlive
);

export const recoveryCodeAtom = Atom.make(Option.none<Redacted.Redacted<string>>()).pipe(
  Atom.keepAlive
);

export const authenticationViewAtom = Atom.make((get): AuthenticationState => {
  const state = get(authenticationAtom);

  return Predicate.isTagged(state, "Choosing") &&
    state.notice === undefined &&
    get(sessionEndedAtom)
    ? Choosing.make({ ...state, notice: SessionEnded.make({}) })
    : state;
});

export const signedInAtom = Atom.make(
  (get): boolean =>
    Predicate.isTagged(get(sessionAtom), "SignedIn") &&
    !Predicate.isTagged(get(authenticationAtom), "RecoveryCode")
);

const unavailableNotice = (): Option.Option<Notice> => Option.some(Unavailable.make({}));

const refusedNotice = (): Option.Option<Notice> => Option.some(Refused.make({}));

const notices: Readonly<
  Record<SessionFailure["reason"], (provider: Provider) => Option.Option<Notice>>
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

const noticeFor = (failure: SessionFailure, provider: Provider): Option.Option<Notice> =>
  notices[failure.reason](provider);

type Owner = WebSessionOwner["Service"];

type Attempt = Readonly<{
  provider: Provider;
  intent: Intent;
  consentRevision: string;
  disclosure: Choosing["disclosure"];
}>;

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

const disclosureOf = ({ client }: Dependencies): Effect.Effect<Choosing["disclosure"]> =>
  client.appProviderAuthentication.disclosure().pipe(
    retryLimited,
    Effect.map(({ revision, text, policy }) =>
      DisclosureReady.make({ disclosure: { revision, text, policyUrl: policy.publicUrl } })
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

    const setDisclosure = (disclosure: Choosing["disclosure"]): Effect.Effect<void> =>
      updateState(owner, registry, (state) =>
        Predicate.isTagged(state, "Choosing") ? Choosing.make({ ...state, disclosure }) : state
      );

    yield* setDisclosure(DisclosureLoading.make({}));
    yield* setDisclosure(yield* disclosureOf(dependencies));
  }).pipe(Effect.withSpan("AuthenticationModel.loadDisclosure"));

const restartChoosing = (attempt: Attempt, notice: Option.Option<Notice>): Choosing =>
  Choosing.make({
    intent: attempt.intent,
    accepted: attempt.intent === "signup",
    disclosure: attempt.disclosure,
    ...Option.match(notice, {
      onNone: () => ({}),
      onSome: (value) => ({ notice: value }),
    }),
  });

type SignIn = Readonly<{
  registry: AtomRegistry.AtomRegistry;
  attempt: Attempt;
  sheet: ProviderSheet["Service"];
}>;

const signInWith = (
  { owner, client, apiOrigin }: Dependencies,
  { registry, attempt, sheet }: SignIn
): Effect.Effect<void> => {
  const showRecoveryCode = (code: Redacted.Redacted<string>): Effect.Effect<void> =>
    Effect.andThen(
      owner.writeIfCurrent(registry, recoveryCodeAtom, Option.some(code)),
      owner.writeIfCurrent(registry, authenticationAtom, RecoveryCode.make({}))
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

const consentRevisionOf = (state: Choosing): Option.Option<string> => {
  const { intent, accepted, disclosure } = state;

  if (intent === "login") return Option.some("");

  return accepted && Predicate.isTagged(disclosure, "Ready")
    ? Option.some(disclosure.disclosure.revision)
    : Option.none();
};

const continueWithProvider = (
  dependencies: Dependencies,
  attempts: FiberHandle.FiberHandle<void, never>
): ((provider: Provider, sheet: ProviderSheet["Service"]) => Effect.Effect<void>) =>
  Effect.fn("AuthenticationModel.continueWith")(function* (
    provider: Provider,
    sheet: ProviderSheet["Service"]
  ) {
    const { owner } = dependencies;
    const registry = yield* owner.registry;
    const current = registry.get(authenticationAtom);

    if (!Predicate.isTagged(current, "Choosing")) return;

    const consentRevision = consentRevisionOf(current);

    if (Option.isNone(consentRevision)) return;

    const { intent, disclosure } = current;

    yield* owner.writeIfCurrent(registry, sessionEndedAtom, false);
    yield* owner.writeIfCurrent(registry, authenticationAtom, Waiting.make({ provider, intent }));

    const fiber = yield* FiberHandle.run(attempts)(
      signInWith(dependencies, {
        registry,
        attempt: { provider, intent, consentRevision: consentRevision.value, disclosure },
        sheet,
      })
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
      Choosing.make({ intent, accepted: false, disclosure: current.disclosure })
    );

    if (intent === "signup" && !Predicate.isTagged(current.disclosure, "Ready")) {
      yield* loadDisclosureWith(dependencies);
    }
  });

const acknowledgeWith = (owner: Owner): Effect.Effect<void> =>
  Effect.gen(function* () {
    const registry = yield* owner.registry;

    yield* owner.writeIfCurrent(registry, recoveryCodeAtom, Option.none());
    yield* updateState(owner, registry, (state) =>
      Predicate.isTagged(state, "RecoveryCode") ? choosingLogin : state
    );
  }).pipe(Effect.withSpan("AuthenticationModel.acknowledgeRecoveryCode"));

export class AuthenticationModel extends Context.Service<
  AuthenticationModel,
  {
    readonly state: Effect.Effect<AuthenticationState>;
    readonly recoveryCode: Effect.Effect<Option.Option<Redacted.Redacted<string>>>;
    readonly chooseIntent: (intent: Intent) => Effect.Effect<void>;
    readonly acceptConsent: (accepted: boolean) => Effect.Effect<void>;
    readonly loadDisclosure: Effect.Effect<void>;
    readonly continueWith: (
      provider: Provider,
      sheet: ProviderSheet["Service"]
    ) => Effect.Effect<void>;
    readonly cancel: Effect.Effect<void>;
    readonly acknowledgeRecoveryCode: Effect.Effect<void>;
  }
>()("@fidy/mobile/features/authentication/model/AuthenticationModel") {
  static readonly make = Effect.gen(function* () {
    const owner = yield* WebSessionOwner;
    const apiOrigin = yield* ApiOrigin;
    const transport = yield* BearerTransport;
    const attempts = yield* FiberHandle.make<void, never>();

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
        updateChoosing(owner, (state) => Choosing.make({ ...state, accepted })).pipe(
          Effect.withSpan("AuthenticationModel.acceptConsent")
        ),
      loadDisclosure: loadDisclosureWith(dependencies),
      continueWith: continueWithProvider(dependencies, attempts),
      cancel: FiberHandle.clear(attempts).pipe(Effect.withSpan("AuthenticationModel.cancel")),
      acknowledgeRecoveryCode: acknowledgeWith(owner),
    });
  });

  static readonly layer = Layer.effect(this, this.make);
}
