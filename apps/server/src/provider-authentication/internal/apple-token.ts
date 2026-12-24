import { Clock, ConfigProvider, DateTime, Effect, Option, Redacted, Schema } from "effect";
import type { HttpClient } from "effect/http";
import { SignJWT, importPKCS8, jwtVerify } from "jose";
import { AppleSigningKeysHttp, ProviderOidcHttp } from "~/outbound-http/operations";
import { AppleIdentityToken } from "~/provider-authentication/declarations";
import type { ProviderConfiguration } from "~/provider-authentication/provider-authentication-contract";
import { loadApplePrivateKey } from "~/secret-material/operations";
import { exchangeToken } from "./code-exchange";
import { providerConfiguration } from "./configuration";
import {
  issuanceRefusal,
  jwtVerificationFailure,
  maximumEmailLength,
  maximumSubjectLength,
  signingKeySet,
  verificationRefusal,
} from "./jwt";
import type {
  ProviderVerificationFailure,
  Validation,
  VerifiedProviderIdentity,
} from "./token-contract";

export const appleIssuer = "https://appleid.apple.com";

const successStatus = 200;

const millisecondsPerSecond = 1000;

const Claims = Schema.Struct({
  iss: Schema.Literal(appleIssuer),
  sub: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(maximumSubjectLength)),
  nonce: Schema.String,
  iat: Schema.Int,
  exp: Schema.Int,
  email: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(maximumEmailLength))),
});

const signingKeys = Effect.gen(function* () {
  const http = yield* AppleSigningKeysHttp.make;
  const response = yield* http.signingKeys;

  if (response.status !== successStatus) return yield* Effect.fail("refused" as const);

  return yield* signingKeySet(response.body);
}).pipe(Effect.mapError(() => verificationRefusal("signing_keys_failed")));

export const verifyAppleIdentityToken = Effect.fn("verifyAppleIdentityToken")(function* ({
  token,
  audience,
  nonce,
}: Readonly<{
  token: Redacted.Redacted<typeof AppleIdentityToken.Type>;
  audience: string;
  nonce: string;
}>): Effect.fn.Return<
  VerifiedProviderIdentity,
  ProviderVerificationFailure,
  HttpClient.HttpClient
> {
  const keys = yield* signingKeys;
  const current = yield* Clock.currentTimeMillis;

  const verified = yield* Effect.tryPromise({
    try: () =>
      jwtVerify(Redacted.value(token), keys, {
        issuer: appleIssuer,
        audience,
        algorithms: ["RS256"],
        requiredClaims: ["iss", "sub", "aud", "exp", "iat", "nonce"],
        clockTolerance: 0,
        currentDate: DateTime.toDateUtc(DateTime.makeUnsafe(current)),
      }),
    catch: jwtVerificationFailure,
  });

  const claims = yield* Schema.decodeUnknownEffect(Claims)(verified.payload).pipe(
    Effect.mapError(() => verificationRefusal("claims_invalid"))
  );

  const refused = issuanceRefusal({
    nonce: claims.nonce,
    issuedAt: claims.iat,
    expectedNonce: nonce,
    current,
  });

  if (Option.isSome(refused)) return yield* refused.value;

  return {
    issuer: appleIssuer,
    subject: claims.sub,
    contactEmail: Option.fromUndefinedOr(claims.email),
    expiresAtMs: claims.exp * millisecondsPerSecond,
  };
});

const clientSecretLifetimeSeconds = 300;

const signingAlgorithm = "ES256";

const appleClientSecret = Effect.fn("appleClientSecret")(
  function* (environment: ProviderConfiguration, clientId: string) {
    const privateKey = yield* loadApplePrivateKey.pipe(
      Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown(environment))
    );

    const key = yield* Effect.tryPromise(() =>
      importPKCS8(Redacted.value(privateKey), signingAlgorithm)
    );

    const issuedAt = Math.floor((yield* Clock.currentTimeMillis) / millisecondsPerSecond);

    const secret = yield* Effect.tryPromise(() =>
      new SignJWT()
        .setProtectedHeader({ alg: signingAlgorithm, kid: environment.APPLE_KEY_ID ?? "" })
        .setIssuer(environment.APPLE_TEAM_ID ?? "")
        .setSubject(clientId)
        .setAudience(appleIssuer)
        .setIssuedAt(issuedAt)
        .setExpirationTime(issuedAt + clientSecretLifetimeSeconds)
        .sign(key)
    );

    return Redacted.make(secret);
  },
  Effect.mapError(() => verificationRefusal("configuration_invalid"))
);

export const validateAppleToken = Effect.fn("validateAppleToken")(function* ({
  environment,
  query,
  verifier,
  attempt,
}: Validation): Effect.fn.Return<
  VerifiedProviderIdentity,
  ProviderVerificationFailure | "invalid",
  HttpClient.HttpClient
> {
  const code = query.get("code");

  if (code === null) return yield* Effect.fail("invalid" as const);
  const { clientId, redirectUri } = providerConfiguration({ environment, provider: "apple" });

  const http = yield* ProviderOidcHttp.make({
    provider: "apple",
    clientId,
    clientSecret: yield* appleClientSecret(environment, clientId),
    redirectUri,
  });

  const { id_token: idToken } = yield* exchangeToken({ http, code, verifier });

  const token = yield* Schema.decodeEffect(AppleIdentityToken)(idToken).pipe(
    Effect.mapError(() => verificationRefusal("token_response_invalid"))
  );

  return yield* verifyAppleIdentityToken({
    token: Redacted.make(token),
    audience: clientId,
    nonce: attempt.nonce,
  });
});
