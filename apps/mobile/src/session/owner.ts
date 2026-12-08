import { AppLoginApi, FidyApi, TokenAuthorizationClientAnonymousLive } from "@fidy/server/client";
import { Context, Effect, Layer, Option, Predicate, Ref, Schema } from "effect";
import { HttpClient, HttpClientError } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import { Atom, AtomRegistry } from "effect/reactivity";
import {
  type FixtureName,
  SessionFailure,
  type SessionState,
  SignedIn,
  signedOut,
} from "./contract";
import { redeemApprovedPairing } from "./pairing";
import { PairingApproval } from "./pairing-approval";
import { SecureStorage } from "./secure-storage";
import { BearerTransport } from "../transport/http";

const unauthorizedStatus = 401;

export const sessionAtom = Atom.make<SessionState>(signedOut).pipe(Atom.keepAlive);

const unavailable = (): SessionFailure => SessionFailure.make({ reason: "Unavailable" });

const isUnauthorized = (failure: unknown): boolean =>
  HttpClientError.isHttpClientError(failure) &&
  Option.exists(
    Option.fromNullishOr(failure.response),
    (response) => response.status === unauthorizedStatus
  );

const isUnauthenticated = (failure: unknown): boolean =>
  Predicate.isTagged(failure, "Unauthenticated");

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

const disposeRegistry = (registry: AtomRegistry.AtomRegistry): void => registry.dispose();

const asSessionFailure = (failure: unknown): SessionFailure =>
  Schema.is(SessionFailure)(failure) ? failure : unavailable();

const makeSessionRegistry = Effect.gen(function* () {
  const storage = yield* SecureStorage;
  const registry = yield* Ref.make(AtomRegistry.make());

  yield* Effect.addFinalizer(() => Effect.map(Ref.get(registry), disposeRegistry));

  const retire = Effect.gen(function* () {
    yield* storage.remove;
    const previous = yield* Ref.getAndSet(registry, AtomRegistry.make());

    previous.dispose();

    return signedOut;
  });

  const project = (state: SessionState): Effect.Effect<SessionState> =>
    Effect.map(Ref.get(registry), (current) => {
      current.set(sessionAtom, state);

      return state;
    });

  return { current: Ref.get(registry), retire, project };
});

export class WebSessionOwner extends Context.Service<
  WebSessionOwner,
  {
    readonly login: (fixture: FixtureName) => Effect.Effect<SessionState, SessionFailure>;
    readonly logout: Effect.Effect<SessionState, SessionFailure>;
    readonly state: Effect.Effect<SessionState>;
    readonly registry: Effect.Effect<AtomRegistry.AtomRegistry>;
  }
>()("@fidy/mobile/session/owner/WebSessionOwner") {
  static readonly make = Effect.gen(function* () {
    const baseUrl = yield* ApiOrigin;
    const storage = yield* SecureStorage;
    const approval = yield* PairingApproval;
    const transport = yield* BearerTransport;
    const registry = yield* makeSessionRegistry;
    const identity = yield* makeIdentity;
    const httpClient = yield* HttpClient.HttpClient;
    const anonymous = yield* HttpApiClient.makeWith(AppLoginApi, { httpClient, baseUrl });

    const authenticated = yield* HttpApiClient.makeWith(AppLoginApi, {
      httpClient: transport.client,
      baseUrl,
    });

    const loadUser = identity.getCurrentUser().pipe(
      Effect.flatMap(({ data: { id, serviceMarket, locale, timeZone } }) =>
        registry.project(SignedIn.make({ user: { id, serviceMarket, locale, timeZone } }))
      ),
      Effect.catchIf(isUnauthenticated, () =>
        Effect.andThen(registry.retire, Effect.fail(SessionFailure.make({ reason: "SignedOut" })))
      ),
      Effect.mapError(asSessionFailure)
    );

    const login = Effect.fn("WebSessionOwner.login")(function* (fixture: FixtureName) {
      if (Option.isSome(yield* storage.read)) {
        return yield* SessionFailure.make({ reason: "AlreadySignedIn" });
      }

      const started = yield* anonymous.appLogin
        .startPairing()
        .pipe(Effect.mapError(() => unavailable()));

      yield* approval.approve(started.publicCode, fixture);
      yield* storage.write(yield* redeemApprovedPairing({ client: anonymous, started }));

      return yield* loadUser;
    });

    const revoke = authenticated.appLogin.logout().pipe(
      Effect.catchIf(isUnauthorized, () => Effect.void),
      Effect.mapError(unavailable)
    );

    const logout = Effect.gen(function* () {
      if (Option.isSome(yield* storage.read)) yield* revoke;

      return yield* registry.retire;
    }).pipe(Effect.withSpan("WebSessionOwner.logout"));

    return WebSessionOwner.of({
      login,
      logout,
      state: Effect.map(registry.current, (current) => current.get(sessionAtom)).pipe(
        Effect.withSpan("WebSessionOwner.state")
      ),
      registry: registry.current,
    });
  });

  static readonly layer = Layer.effect(this, this.make);
}
