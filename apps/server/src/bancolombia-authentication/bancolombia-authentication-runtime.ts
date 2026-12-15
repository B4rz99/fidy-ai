import { Digest, SecureRandom } from "effect/crypto";
import {
  ConnectionAuthorizationUnavailable,
  type ConnectionBankActivation,
  type ConnectionBankCleanup,
  type ConnectionBankPreparation,
} from "~/connections/connections-contract";
import { Clock, Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { OutboundHttpLive } from "../../cloudflare/outbound-http/runtime";
import { sandboxPublicKey } from "~/bancolombia-sandbox/bancolombia-sandbox-contract";
import {
  BancolombiaAuthenticationFailed,
  BancolombiaAuthorizationFailed,
  BancolombiaConsentProfile,
  type BancolombiaSandboxEnvironment,
} from "./bancolombia-authentication-contract";
import {
  activateBancolombiaSandbox,
  type authenticateBancolombiaSandbox,
  authorizeBancolombiaSandbox,
  revokeBancolombiaSandboxGrant,
  verifyBancolombiaSandboxTokenLifecycle,
} from "./bancolombia-authentication";

const maximumPrivateKeyLength = 20000;

const maximumProfileLength = 8192;

const workerSecureRandom = SecureRandom.make((size) =>
  crypto.getRandomValues(new Uint8Array(size))
);

const withSandboxClient = <A, E, R>(
  environment: BancolombiaSandboxEnvironment,
  run: (input: Parameters<typeof authenticateBancolombiaSandbox>[0]) => Effect.Effect<A, E, R>
): Effect.Effect<A, E | BancolombiaAuthenticationFailed, R> =>
  Effect.gen(function* () {
    const binding = environment.BANCOLOMBIA_SANDBOX_MTLS;
    const clientId = environment.BANCOLOMBIA_SANDBOX_CLIENT_ID;
    const key = environment.BANCOLOMBIA_SANDBOX_PRIVATE_KEY_PEM;

    if (
      binding === undefined ||
      clientId === undefined ||
      key === undefined ||
      key.length === 0 ||
      key.length > maximumPrivateKeyLength ||
      !Schema.is(Schema.String.check(Schema.isUUID()))(clientId)
    ) {
      return yield* new BancolombiaAuthenticationFailed({ stage: "bancolombia_configuration" });
    }

    const fetch: typeof globalThis.fetch = Object.assign(
      (input: string | URL | Request, init?: RequestInit) => binding.fetch(input, init),
      { preconnect: globalThis.fetch.preconnect }
    );

    const services = yield* Layer.build(OutboundHttpLive).pipe(
      Effect.provideService(FetchHttpClient.Fetch, fetch)
    );

    const digest = Context.get(yield* Layer.build(Digest.layerWebCrypto), Digest.Digest);

    return yield* run({
      secureRandom: workerSecureRandom,
      digest,
      clientId,
      privateKey: Redacted.make(key),
      publicKey: sandboxPublicKey,
      httpClient: Context.get(services, HttpClient.HttpClient),
    }).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
  }).pipe(Effect.scoped);

export const verifyBancolombiaSandboxAuthentication = (
  environment: BancolombiaSandboxEnvironment
): Effect.Effect<void, BancolombiaAuthenticationFailed> =>
  withSandboxClient(environment, verifyBancolombiaSandboxTokenLifecycle);

const sandboxProfile = (
  environment: BancolombiaSandboxEnvironment
): Option.Option<BancolombiaConsentProfile> =>
  Option.flatMap(
    Option.fromUndefinedOr(environment.BANCOLOMBIA_SANDBOX_CONSENT_PROFILE).pipe(
      Option.filter((value) => value.length <= maximumProfileLength)
    ),
    Schema.decodeUnknownOption(Schema.fromJsonString(BancolombiaConsentProfile))
  );

export const bancolombiaSandboxAdmission = (
  environment: BancolombiaSandboxEnvironment
): Option.Option<Readonly<{ userId: string; startsAt: number; expiresAt: number }>> =>
  Option.map(sandboxProfile(environment), ({ userId, admission }) => ({
    userId,
    startsAt: admission.startsAt.epochMilliseconds,
    expiresAt: admission.expiresAt.epochMilliseconds,
  }));

const prepareProfile = (
  environment: BancolombiaSandboxEnvironment,
  profile: BancolombiaConsentProfile,
  request: Parameters<ConnectionBankPreparation["prepare"]>[0]
): ReturnType<ConnectionBankPreparation["prepare"]> =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;

    if (
      request.userId !== profile.userId ||
      now < profile.admission.startsAt.epochMilliseconds ||
      now >= profile.admission.expiresAt.epochMilliseconds
    ) {
      return yield* new ConnectionAuthorizationUnavailable({ cause: undefined });
    }

    return yield* withSandboxClient(environment, (client) =>
      authorizeBancolombiaSandbox({
        ...client,
        ...request,
        expiresAtMilliseconds: Math.min(
          request.expiresAtMilliseconds,
          profile.admission.expiresAt.epochMilliseconds
        ),
        profile: Redacted.make(profile),
        recordConsent: (consentId) =>
          request
            .recordConsent(consentId)
            .pipe(Effect.mapError((cause) => new BancolombiaAuthorizationFailed({ cause }))),
      })
    ).pipe(Effect.mapError((cause) => new ConnectionAuthorizationUnavailable({ cause })));
  });

export const bancolombiaSandboxPreparation = (
  input: Readonly<{ environment: BancolombiaSandboxEnvironment; userId: string }>
): Option.Option<ConnectionBankPreparation> =>
  Option.filter(
    sandboxProfile(input.environment),
    (profile) => profile.userId === input.userId
  ).pipe(
    Option.map((profile) => ({
      intent: profile.intent,
      prepare: (request) => prepareProfile(input.environment, profile, request),
    }))
  );

const activateProfile = (
  environment: BancolombiaSandboxEnvironment,
  profile: BancolombiaConsentProfile,
  request: Parameters<ConnectionBankActivation["activate"]>[0]
): ReturnType<ConnectionBankActivation["activate"]> =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;

    if (
      request.userId !== profile.userId ||
      now < profile.admission.startsAt.epochMilliseconds ||
      now >= profile.admission.expiresAt.epochMilliseconds
    ) {
      return yield* new ConnectionAuthorizationUnavailable({ cause: undefined });
    }

    return yield* withSandboxClient(environment, (client) =>
      activateBancolombiaSandbox({
        ...client,
        ...request,
        expiresAtMilliseconds: Math.min(
          request.expiresAtMilliseconds,
          profile.admission.expiresAt.epochMilliseconds
        ),
        retainGrant: (grant) =>
          request
            .retainGrant(grant)
            .pipe(Effect.mapError((cause) => new BancolombiaAuthorizationFailed({ cause }))),
      })
    );
  }).pipe(Effect.mapError((cause) => new ConnectionAuthorizationUnavailable({ cause })));

export const bancolombiaSandboxActivation = (
  input: Readonly<{ environment: BancolombiaSandboxEnvironment; userId: string }>
): Option.Option<ConnectionBankActivation> =>
  Option.filter(
    sandboxProfile(input.environment),
    (profile) => profile.userId === input.userId
  ).pipe(
    Option.map((profile) => ({
      clientId: input.environment.BANCOLOMBIA_SANDBOX_CLIENT_ID ?? "",
      activate: (request) => activateProfile(input.environment, profile, request),
    }))
  );

export const bancolombiaSandboxCleanup = (
  environment: BancolombiaSandboxEnvironment
): Option.Option<ConnectionBankCleanup> => {
  const clientId = environment.BANCOLOMBIA_SANDBOX_CLIENT_ID;

  if (clientId === undefined || !Schema.is(Schema.String.check(Schema.isUUID()))(clientId)) {
    return Option.none();
  }

  return Option.some({
    clientId,
    revoke: (input) =>
      withSandboxClient(environment, (client) =>
        revokeBancolombiaSandboxGrant({
          ...client,
          grant: input.grant,
          proof: Option.some({
            observedTokens: input.observedTokens,
            recordActive: (tokenType) =>
              input
                .recordActive(tokenType)
                .pipe(Effect.mapError((cause) => new BancolombiaAuthorizationFailed({ cause }))),
          }),
        })
      ).pipe(Effect.mapError((cause) => new ConnectionAuthorizationUnavailable({ cause }))),
  });
};
