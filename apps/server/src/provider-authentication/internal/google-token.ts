import { Clock, type Config, ConfigProvider, Data, DateTime, Effect, Option, Schema } from "effect";
import type { HttpClient } from "effect/http";
import { type createLocalJWKSet, jwtVerify } from "jose";
import { ProviderOidcHttp } from "~/outbound-http/operations";
import type { ProviderOidcHttpService } from "~/outbound-http/declarations";
import { loadGoogleClientSecret } from "~/secret-material/operations";

import type { ProviderConfiguration } from "~/provider-authentication/provider-authentication-contract";
import { exchangeToken, verificationFailure } from "./code-exchange";
import {
  issuanceRefusal,
  jwtVerificationFailure,
  maximumEmailLength,
  maximumSubjectLength,
  signingKeySet,
} from "./jwt";
import {
  ProviderVerificationFailure,
  type Validation,
  type VerifiedProviderIdentity,
} from "./token-contract";

const OidcRequest = Data.taggedEnum<Parameters<ProviderOidcHttpService["execute"]>[0]>();

const successStatus = 200;

const millisecondsPerSecond = 1000;

const Claims = Schema.Struct({
  iss: Schema.Literals(["https://accounts.google.com", "accounts.google.com"]),
  sub: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(maximumSubjectLength)),
  nonce: Schema.String,
  exp: Schema.Int,
  iat: Schema.Int,
  email: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(maximumEmailLength))),
  azp: Schema.optionalKey(Schema.String),
});

const validClaims = ({
  claims,
  attempt,
  current,
  clientId,
  multipleAudiences,
}: Readonly<{
  claims: typeof Claims.Type;
  attempt: Validation["attempt"];
  current: number;
  clientId: string;
  multipleAudiences: boolean;
}>): Effect.Effect<void, ProviderVerificationFailure> => {
  const refused = issuanceRefusal({
    nonce: claims.nonce,
    issuedAt: claims.iat,
    expectedNonce: attempt.nonce,
    current,
  });

  if (Option.isSome(refused)) return Effect.fail(refused.value);

  if (
    (claims.azp !== undefined && claims.azp !== clientId) ||
    (multipleAudiences && claims.azp !== clientId)
  ) {
    return Effect.fail(
      new ProviderVerificationFailure({
        reason: "authorized_party_mismatch",
        cause: Option.none(),
      })
    );
  }

  return Effect.void;
};

const googleHttp = (
  environment: ProviderConfiguration
): Effect.Effect<ProviderOidcHttpService, Config.ConfigError, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const clientSecret = yield* loadGoogleClientSecret.pipe(
      Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown(environment))
    );

    return yield* ProviderOidcHttp.make({
      provider: "google",
      clientId: environment.GOOGLE_CLIENT_ID ?? "",
      clientSecret,
      redirectUri: environment.GOOGLE_REDIRECT_URI ?? "",
    });
  });

const signingKeys = (
  http: ProviderOidcHttpService
): Effect.Effect<
  ReturnType<typeof createLocalJWKSet>,
  Effect.Error<ReturnType<ProviderOidcHttpService["execute"]>> | Schema.SchemaError | "invalid"
> =>
  Effect.gen(function* () {
    const response = yield* http.execute(OidcRequest.SigningKeys());

    if (response.status !== successStatus) {
      return yield* Effect.fail("invalid" as const);
    }

    return yield* signingKeySet(response.body);
  });

export const validateGoogleToken = (
  input: Validation
): Effect.Effect<
  VerifiedProviderIdentity,
  ProviderVerificationFailure | "invalid",
  HttpClient.HttpClient
> =>
  Effect.gen(function* () {
    const code = input.query.get("code");

    if (code === null) {
      return yield* Effect.fail("invalid" as const);
    }

    const clientId = input.environment.GOOGLE_CLIENT_ID ?? "";

    const http = yield* googleHttp(input.environment).pipe(
      Effect.mapError(verificationFailure("configuration_invalid"))
    );

    const token = yield* exchangeToken({ http, code, verifier: input.verifier });

    const keys = yield* signingKeys(http).pipe(
      Effect.mapError(verificationFailure("signing_keys_failed"))
    );

    const current = yield* Clock.currentTimeMillis;

    const verified = yield* Effect.tryPromise({
      try: () =>
        jwtVerify(token.id_token, keys, {
          issuer: ["https://accounts.google.com", "accounts.google.com"],
          audience: clientId,
          algorithms: ["RS256"],
          requiredClaims: ["iss", "sub", "aud", "exp", "iat", "nonce"],
          clockTolerance: 0,
          currentDate: DateTime.toDateUtc(DateTime.makeUnsafe(current)),
        }),
      catch: jwtVerificationFailure,
    });

    const claims = yield* Schema.decodeUnknownEffect(Claims)(verified.payload).pipe(
      Effect.mapError(verificationFailure("claims_invalid"))
    );

    yield* validClaims({
      claims,
      attempt: input.attempt,
      current,
      clientId,
      multipleAudiences: Array.isArray(verified.payload.aud) && verified.payload.aud.length > 1,
    });

    return {
      issuer: "https://accounts.google.com",
      subject: claims.sub,
      contactEmail: Option.fromUndefinedOr(claims.email),
      expiresAtMs: claims.exp * millisecondsPerSecond,
    };
  });
