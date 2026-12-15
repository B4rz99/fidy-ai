import { Clock, DateTime, Effect, Option, Redacted, Schema } from "effect";
import type { HttpClient } from "effect/http";
import { jwtVerify } from "jose";
import { AppleSigningKeysHttp } from "~/outbound-http/operations";
import { AppleIdentityToken } from "~/provider-authentication/declarations";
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

export const validateAppleToken = (
  input: Validation
): Effect.Effect<
  VerifiedProviderIdentity,
  ProviderVerificationFailure | "invalid",
  HttpClient.HttpClient
> => {
  const token = Schema.decodeOption(AppleIdentityToken)(input.query.get("id_token") ?? "");

  return Option.isNone(token)
    ? Effect.fail("invalid" as const)
    : verifyAppleIdentityToken({
        token: Redacted.make(token.value),
        audience: providerConfiguration({ environment: input.environment, provider: "apple" })
          .clientId,
        nonce: input.attempt.nonce,
      });
};
