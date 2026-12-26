import {
  AppLoginApi,
  FidyApi,
  type StartedBrowserLoginPairing,
  TokenAuthorizationClientAnonymousLive,
} from "@fidy/server/client";
import {
  Context,
  Effect,
  Layer,
  Match,
  Option,
  Predicate,
  Schema,
  type Stream,
  SubscriptionRef,
} from "effect";
import { HttpClient, HttpClientError, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import { Atom, AtomRegistry } from "effect/reactivity";
import {
  SessionFailure,
  type SessionState,
  SignedIn,
  type SignedInUser,
  UserUnavailable,
  signedOut,
} from "./contract";
import { BearerCustody } from "./custody";
import { type RefusalPolicy, redeemApprovedPairing } from "./pairing";
import type { StoredBearer } from "./secure-storage";
import { failureDiagnostic } from "@/transport/diagnostics";
import { BearerTransport } from "@/transport/http";
import { retryLimited } from "@/transport/limits";

const unauthorizedStatus = 401;

const abandonedRevocationDeadline = "3 seconds";

export const sessionAtom = Atom.make<SessionState>(signedOut).pipe(Atom.keepAlive);

export const signedIn = (registry: AtomRegistry.AtomRegistry): Option.Option<SignedInUser> =>
  Match.value(registry.get(sessionAtom)).pipe(
    Match.tag("SignedIn", ({ user }) => Option.some(user)),
    Match.orElse(() => Option.none())
  );

export const isUserUnavailable = (registry: AtomRegistry.AtomRegistry): boolean =>
  Predicate.isTagged(registry.get(sessionAtom), "UserUnavailable");

export const sessionEndedAtom = Atom.make(false).pipe(Atom.keepAlive);

export const startedByLoginAtom = Atom.make(false).pipe(Atom.keepAlive);

export const loggingOutAtom = Atom.make(false).pipe(Atom.keepAlive);

const unavailable = (): SessionFailure => SessionFailure.make({ reason: "Unavailable" });

const isUnauthorizedResponse = (failure: unknown): boolean =>
  HttpClientError.isHttpClientError(failure) &&
  Option.exists(
    Option.fromNullishOr(failure.response),
    (response) => response.status === unauthorizedStatus
  );

export const isUnauthenticatedError = (failure: unknown): boolean =>
  Predicate.isTagged(failure, "Unauthenticated");

export type PairingApprover = (
  pairing: StartedBrowserLoginPairing
) => Effect.Effect<void, SessionFailure>;

export class ApiOrigin extends Context.Service<ApiOrigin, string>()(
  "@fidy/mobile/session/owner/ApiOrigin"
) {}

const makeIdentity = Effect.gen(function* () {
  const transport = yield* BearerTransport;
  const authorization = yield* Layer.build(TokenAuthorizationClientAnonymousLive);

  return yield* HttpApiClient.group(FidyApi, {
    group: "identity",
    httpClient: transport.client,
    baseUrl: yield* ApiOrigin,
  }).pipe(Effect.provideContext(authorization));
});

const makeAppLoginClients = Effect.gen(function* () {
  const baseUrl = yield* ApiOrigin;
  const transport = yield* BearerTransport;

  const revoke = (bearer: StoredBearer): Effect.Effect<void, SessionFailure> =>
    HttpApiClient.makeWith(AppLoginApi, {
      httpClient: HttpClient.mapRequest(transport.anonymous, HttpClientRequest.bearerToken(bearer)),
      baseUrl,
    }).pipe(
      Effect.flatMap((holder) => holder.appLogin.logout()),
      Effect.catchIf(isUnauthorizedResponse, () => Effect.void),
      Effect.tapError((failure) =>
        Effect.logWarning("The WebSession was not revoked", failureDiagnostic(failure))
      ),
      Effect.mapError(unavailable)
    );

  return {
    anonymous: yield* HttpApiClient.makeWith(AppLoginApi, {
      httpClient: transport.anonymous,
      baseUrl,
    }),
    revoke,
    revokeAbandoned: (bearer: StoredBearer): Effect.Effect<void> =>
      revoke(bearer).pipe(
        Effect.timeoutOrElse({
          duration: abandonedRevocationDeadline,
          orElse: () => Effect.logWarning("The abandoned WebSession was not revoked in time"),
        }),
        Effect.ignore
      ),
  };
});

const disposeRegistry = (registry: AtomRegistry.AtomRegistry): void => registry.dispose();

const asSessionFailure = (failure: unknown): SessionFailure =>
  Schema.is(SessionFailure)(failure) ? failure : unavailable();

const makeSessionRegistry = Effect.gen(function* () {
  const custody = yield* BearerCustody;
  const registry = yield* SubscriptionRef.make(AtomRegistry.make());

  yield* Effect.addFinalizer(() => registry.pipe(SubscriptionRef.get, Effect.map(disposeRegistry)));

  const successor = (
    current: AtomRegistry.AtomRegistry,
    ended: boolean
  ): AtomRegistry.AtomRegistry => {
    const next = AtomRegistry.make();

    if (ended && !current.get(loggingOutAtom)) next.set(sessionEndedAtom, true);

    return next;
  };

  const replaceIfCurrent = (
    expected: AtomRegistry.AtomRegistry,
    ended: boolean
  ): Effect.Effect<SessionState> =>
    registry.pipe(
      SubscriptionRef.modifySomeEffect((current) =>
        current === expected
          ? Effect.as(custody.discard, [
              Option.some(current),
              Option.some(successor(current, ended)),
            ] as const)
          : Effect.succeed([Option.none(), Option.none()] as const)
      ),
      Effect.map(Option.map(disposeRegistry)),
      Effect.uninterruptible,
      Effect.as(signedOut)
    );

  const endIfCurrent = (expected: AtomRegistry.AtomRegistry): Effect.Effect<SessionState> =>
    replaceIfCurrent(expected, true);

  const retireIfCurrent = (expected: AtomRegistry.AtomRegistry): Effect.Effect<SessionState> =>
    replaceIfCurrent(expected, false);

  const writeIfCurrent = <Value, Update>(
    expected: AtomRegistry.AtomRegistry,
    atom: Atom.Writable<Value, Update>,
    value: Update
  ): Effect.Effect<void> =>
    Effect.sync(() => {
      if (SubscriptionRef.getUnsafe(registry) === expected) expected.set(atom, value);
    });

  const whileCurrent = <E>(
    expected: AtomRegistry.AtomRegistry,
    effect: Effect.Effect<void, E>
  ): Effect.Effect<void, E> =>
    registry.pipe(
      SubscriptionRef.modifySomeEffect((current) =>
        Effect.as(current === expected ? effect : Effect.void, [undefined, Option.none()] as const)
      )
    );

  return {
    current: SubscriptionRef.get(registry),
    changes: SubscriptionRef.changes(registry),
    retireIfCurrent,
    endIfCurrent,
    writeIfCurrent,
    whileCurrent,
  };
});

type SessionRegistry = Effect.Success<typeof makeSessionRegistry>;

type Identity = Effect.Success<typeof makeIdentity>;

const projectedSession = (registry: SessionRegistry): Effect.Effect<SessionState> =>
  Effect.map(registry.current, (current) => current.get(sessionAtom));

const makeLoadUser = (
  registry: SessionRegistry,
  identity: Identity
): Effect.Effect<SessionState, SessionFailure> =>
  Effect.flatMap(registry.current, (session) =>
    retryLimited(identity.getCurrentUser()).pipe(
      Effect.flatMap(({ data: { id, serviceMarket, locale, timeZone } }) =>
        registry.writeIfCurrent(
          session,
          sessionAtom,
          SignedIn.make({ user: { id, serviceMarket, locale, timeZone } })
        )
      ),
      Effect.andThen(projectedSession(registry)),
      Effect.tapError((cause) =>
        isUnauthenticatedError(cause)
          ? Effect.void
          : Effect.logWarning("The current User was not read", failureDiagnostic(cause))
      ),
      Effect.catchIf(isUnauthenticatedError, () =>
        Effect.andThen(
          registry.endIfCurrent(session),
          Effect.fail(SessionFailure.make({ reason: "SignedOut" }))
        )
      ),
      Effect.mapError(asSessionFailure)
    )
  );

const makeState = (
  custody: BearerCustody["Service"],
  registry: SessionRegistry,
  loadUser: Effect.Effect<SessionState, SessionFailure>
): Effect.Effect<SessionState> => {
  const openWithoutUser = Effect.fnUntraced(function* (opened: AtomRegistry.AtomRegistry) {
    const current = yield* registry.current;

    if (
      !current.get(startedByLoginAtom) &&
      Predicate.isTagged(current.get(sessionAtom), "SignedOut")
    ) {
      yield* registry.writeIfCurrent(opened, sessionAtom, UserUnavailable.make({}));
    }

    return yield* projectedSession(registry);
  });

  return Effect.gen(function* () {
    const opened = yield* registry.current;

    if (Option.isNone(yield* custody.usable)) return yield* projectedSession(registry);

    return yield* loadUser.pipe(
      Effect.catch((failure) =>
        failure.reason === "SignedOut" ? Effect.succeed(signedOut) : openWithoutUser(opened)
      )
    );
  }).pipe(Effect.withSpan("WebSessionOwner.state"));
};

const adoptWith = ({
  custody,
  registry,
  loadUser,
  revokeAbandoned,
}: Readonly<{
  custody: BearerCustody["Service"];
  registry: SessionRegistry;
  loadUser: Effect.Effect<SessionState, SessionFailure>;
  revokeAbandoned: (bearer: StoredBearer) => Effect.Effect<void>;
}>): ((
  redeem: Effect.Effect<StoredBearer, SessionFailure>
) => Effect.Effect<SessionState, SessionFailure>) => {
  const abandon = Effect.fnUntraced(function* (bearer: StoredBearer) {
    yield* revokeAbandoned(bearer);
    yield* custody.discard;
    yield* registry.writeIfCurrent(yield* registry.current, sessionAtom, signedOut);
  });

  const markStarted = Effect.flatMap(registry.current, (current) =>
    registry.writeIfCurrent(current, startedByLoginAtom, true)
  );

  return (redeem) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.flatMap(restore(redeem), (bearer) =>
        custody.keep(bearer).pipe(
          Effect.tapError(() => abandon(bearer)),
          Effect.andThen(markStarted),
          Effect.andThen(restore(loadUser)),
          Effect.onInterrupt(() => abandon(bearer))
        )
      )
    );
};

const makeResume = (
  custody: BearerCustody["Service"],
  loadUser: Effect.Effect<SessionState, SessionFailure>
): Effect.Effect<Option.Option<SessionState>, SessionFailure> =>
  Effect.gen(function* () {
    if (Option.isNone(yield* custody.usable)) return Option.none<SessionState>();

    return yield* loadUser.pipe(
      Effect.asSome,
      Effect.catchIf(
        (failure) => failure.reason === "SignedOut",
        () => Effect.succeed(Option.none<SessionState>())
      )
    );
  }).pipe(Effect.withSpan("WebSessionOwner.resume"));

const makeLogout = (
  custody: BearerCustody["Service"],
  registry: SessionRegistry,
  revoke: (bearer: StoredBearer) => Effect.Effect<void, SessionFailure>
): Effect.Effect<SessionState, SessionFailure> =>
  Effect.gen(function* () {
    const leaving = yield* registry.current;

    if (leaving.get(loggingOutAtom)) return yield* projectedSession(registry);

    const revokeAndRetire = Effect.gen(function* () {
      const bearer = yield* custody.storedIgnoringGate;

      if (Option.isSome(bearer)) yield* revoke(bearer.value);

      return yield* registry.retireIfCurrent(leaving);
    });

    yield* registry.writeIfCurrent(leaving, loggingOutAtom, true);

    return yield* Effect.ensuring(
      revokeAndRetire,
      registry.writeIfCurrent(leaving, loggingOutAtom, false)
    );
  }).pipe(Effect.withSpan("WebSessionOwner.logout"));

export class WebSessionOwner extends Context.Service<
  WebSessionOwner,
  {
    readonly login: (
      approve: PairingApprover,
      onRefusal: RefusalPolicy
    ) => Effect.Effect<SessionState, SessionFailure>;
    readonly logout: Effect.Effect<SessionState, SessionFailure>;
    readonly state: Effect.Effect<SessionState>;
    readonly resume: Effect.Effect<Option.Option<SessionState>, SessionFailure>;
    readonly endIfCurrent: (registry: AtomRegistry.AtomRegistry) => Effect.Effect<SessionState>;
    readonly writeIfCurrent: <Value, Update>(
      registry: AtomRegistry.AtomRegistry,
      atom: Atom.Writable<Value, Update>,
      value: Update
    ) => Effect.Effect<void>;
    readonly whileCurrent: <E>(
      registry: AtomRegistry.AtomRegistry,
      effect: Effect.Effect<void, E>
    ) => Effect.Effect<void, E>;
    readonly registry: Effect.Effect<AtomRegistry.AtomRegistry>;
    readonly registries: Stream.Stream<AtomRegistry.AtomRegistry>;
  }
>()("@fidy/mobile/session/owner/WebSessionOwner") {
  static readonly make = Effect.gen(function* () {
    const custody = yield* BearerCustody;
    const registry = yield* makeSessionRegistry;
    const identity = yield* makeIdentity;
    const { anonymous, revoke, revokeAbandoned } = yield* makeAppLoginClients;

    const loadUser = makeLoadUser(registry, identity);

    const adopt = adoptWith({ custody, registry, loadUser, revokeAbandoned });

    const login = Effect.fn("WebSessionOwner.login")(function* (
      approve: PairingApprover,
      onRefusal: RefusalPolicy
    ) {
      if (Option.isSome(yield* custody.storedIgnoringGate)) {
        return yield* SessionFailure.make({ reason: "AlreadySignedIn" });
      }

      const started = yield* anonymous.appLogin.startPairing().pipe(
        Effect.tapError((failure) =>
          Effect.logWarning("The app pairing did not start", failureDiagnostic(failure))
        ),
        Effect.mapError(() => unavailable())
      );

      yield* approve(started);

      return yield* adopt(redeemApprovedPairing({ client: anonymous, started, onRefusal }));
    });

    return WebSessionOwner.of({
      login,
      logout: makeLogout(custody, registry, revoke),
      state: makeState(custody, registry, loadUser),
      resume: makeResume(custody, loadUser),
      endIfCurrent: registry.endIfCurrent,
      writeIfCurrent: registry.writeIfCurrent,
      whileCurrent: registry.whileCurrent,
      registry: registry.current,
      registries: registry.changes,
    });
  });

  static readonly layer = Layer.effect(this, this.make);
}
