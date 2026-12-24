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
  Option,
  Predicate,
  Schema,
  type Stream,
  SubscriptionRef,
} from "effect";
import { HttpClient, HttpClientError, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import { Atom, AtomRegistry } from "effect/reactivity";
import { SessionFailure, type SessionState, SignedIn, signedOut } from "./contract";
import { type RedemptionPolling, redeemApprovedPairing } from "./pairing";
import { SecureStorage, type StoredBearer } from "./secure-storage";
import { failureDiagnostic } from "@/transport/diagnostics";
import { BearerTransport } from "@/transport/http";
import { retryLimited } from "@/transport/limits";

const unauthorizedStatus = 401;

const abandonedRevocationDeadline = "3 seconds";

export const sessionAtom = Atom.make<SessionState>(signedOut).pipe(Atom.keepAlive);

export const sessionEndedAtom = Atom.make(false).pipe(Atom.keepAlive);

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

  return {
    anonymous: yield* HttpApiClient.makeWith(AppLoginApi, {
      httpClient: transport.anonymous,
      baseUrl,
    }),
    authenticated: yield* HttpApiClient.makeWith(AppLoginApi, {
      httpClient: transport.client,
      baseUrl,
    }),
    revokeAbandoned: (bearer: StoredBearer): Effect.Effect<void> =>
      HttpApiClient.makeWith(AppLoginApi, {
        httpClient: HttpClient.mapRequest(
          transport.anonymous,
          HttpClientRequest.bearerToken(bearer)
        ),
        baseUrl,
      }).pipe(
        Effect.flatMap((holder) => holder.appLogin.logout()),
        Effect.timeout(abandonedRevocationDeadline),
        Effect.catch((failure) =>
          Effect.logWarning("The abandoned WebSession was not revoked", failureDiagnostic(failure))
        )
      ),
  };
});

const disposeRegistry = (registry: AtomRegistry.AtomRegistry): void => registry.dispose();

const asSessionFailure = (failure: unknown): SessionFailure =>
  Schema.is(SessionFailure)(failure) ? failure : unavailable();

const makeSessionRegistry = Effect.gen(function* () {
  const storage = yield* SecureStorage;
  const registry = yield* SubscriptionRef.make(AtomRegistry.make());

  yield* Effect.addFinalizer(() => registry.pipe(SubscriptionRef.get, Effect.map(disposeRegistry)));

  const successor = (ended: boolean): AtomRegistry.AtomRegistry => {
    const next = AtomRegistry.make();

    if (ended) next.set(sessionEndedAtom, true);

    return next;
  };

  const replaceIfCurrent = (
    expected: AtomRegistry.AtomRegistry,
    ended: boolean
  ): Effect.Effect<Option.Option<AtomRegistry.AtomRegistry>> =>
    SubscriptionRef.modifySome(registry, (current) =>
      current === expected
        ? [Option.some(current), Option.some(successor(ended))]
        : [Option.none(), Option.none()]
    );

  const replace = Effect.fnUntraced(function* (
    expected: AtomRegistry.AtomRegistry,
    ended: boolean
  ): Effect.fn.Return<SessionState> {
    const retired = yield* replaceIfCurrent(expected, ended);

    if (Option.isNone(retired)) return signedOut;

    yield* storage.remove;
    retired.value.dispose();

    return signedOut;
  });

  const endIfCurrent = (expected: AtomRegistry.AtomRegistry): Effect.Effect<SessionState> =>
    replace(expected, true);

  const retire = registry.pipe(
    SubscriptionRef.get,
    Effect.flatMap((current) => replace(current, false))
  );

  const writeIfCurrent = <Value, Update>(
    expected: AtomRegistry.AtomRegistry,
    atom: Atom.Writable<Value, Update>,
    value: Update
  ): Effect.Effect<void> =>
    Effect.sync(() => {
      if (SubscriptionRef.getUnsafe(registry) === expected) expected.set(atom, value);
    });

  return {
    current: SubscriptionRef.get(registry),
    changes: SubscriptionRef.changes(registry),
    retire,
    endIfCurrent,
    writeIfCurrent,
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

const adoptWith = ({
  storage,
  registry,
  loadUser,
  revokeAbandoned,
}: Readonly<{
  storage: SecureStorage["Service"];
  registry: SessionRegistry;
  loadUser: Effect.Effect<SessionState, SessionFailure>;
  revokeAbandoned: (bearer: StoredBearer) => Effect.Effect<void>;
}>): ((
  redeem: Effect.Effect<StoredBearer, SessionFailure>
) => Effect.Effect<SessionState, SessionFailure>) => {
  const abandon = Effect.fnUntraced(function* (bearer: StoredBearer) {
    yield* revokeAbandoned(bearer);
    yield* storage.remove;
    yield* registry.writeIfCurrent(yield* registry.current, sessionAtom, signedOut);
  });

  return (redeem) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.flatMap(restore(redeem), (bearer) =>
        storage.write(bearer).pipe(
          Effect.tapError(() => abandon(bearer)),
          Effect.andThen(restore(loadUser)),
          Effect.onInterrupt(() => abandon(bearer))
        )
      )
    );
};

const makeResume = (
  storage: SecureStorage["Service"],
  loadUser: Effect.Effect<SessionState, SessionFailure>
): Effect.Effect<Option.Option<SessionState>, SessionFailure> =>
  Effect.gen(function* () {
    if (Option.isNone(yield* storage.read)) return Option.none<SessionState>();

    return yield* loadUser.pipe(
      Effect.asSome,
      Effect.catchIf(
        (failure) => failure.reason === "SignedOut",
        () => Effect.succeed(Option.none<SessionState>())
      )
    );
  }).pipe(Effect.withSpan("WebSessionOwner.resume"));

export class WebSessionOwner extends Context.Service<
  WebSessionOwner,
  {
    readonly login: (
      approve: PairingApprover,
      polling: RedemptionPolling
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
    readonly registry: Effect.Effect<AtomRegistry.AtomRegistry>;
    readonly registries: Stream.Stream<AtomRegistry.AtomRegistry>;
  }
>()("@fidy/mobile/session/owner/WebSessionOwner") {
  static readonly make = Effect.gen(function* () {
    const storage = yield* SecureStorage;
    const registry = yield* makeSessionRegistry;
    const identity = yield* makeIdentity;
    const { anonymous, authenticated, revokeAbandoned } = yield* makeAppLoginClients;

    const projected = projectedSession(registry);
    const loadUser = makeLoadUser(registry, identity);

    const adopt = adoptWith({ storage, registry, loadUser, revokeAbandoned });

    const login = Effect.fn("WebSessionOwner.login")(function* (
      approve: PairingApprover,
      polling: RedemptionPolling
    ) {
      if (Option.isSome(yield* storage.read)) {
        return yield* SessionFailure.make({ reason: "AlreadySignedIn" });
      }

      const started = yield* anonymous.appLogin.startPairing().pipe(
        Effect.tapError((failure) =>
          Effect.logWarning("The app pairing did not start", failureDiagnostic(failure))
        ),
        Effect.mapError(() => unavailable())
      );

      yield* approve(started);

      return yield* adopt(redeemApprovedPairing({ client: anonymous, started, polling }));
    });

    const revoke = authenticated.appLogin.logout().pipe(
      Effect.catchIf(isUnauthorizedResponse, () => Effect.void),
      Effect.mapError(unavailable)
    );

    const logout = Effect.gen(function* () {
      if (Option.isSome(yield* storage.read)) yield* revoke;

      return yield* registry.retire;
    }).pipe(Effect.withSpan("WebSessionOwner.logout"));

    const state = Effect.gen(function* () {
      if (Option.isNone(yield* storage.read)) return yield* projected;

      return yield* loadUser.pipe(
        Effect.catch((failure) =>
          failure.reason === "SignedOut" ? Effect.succeed(signedOut) : projected
        )
      );
    }).pipe(Effect.withSpan("WebSessionOwner.state"));

    return WebSessionOwner.of({
      login,
      logout,
      state,
      resume: makeResume(storage, loadUser),
      endIfCurrent: registry.endIfCurrent,
      writeIfCurrent: registry.writeIfCurrent,
      registry: registry.current,
      registries: registry.changes,
    });
  });

  static readonly layer = Layer.effect(this, this.make);
}
