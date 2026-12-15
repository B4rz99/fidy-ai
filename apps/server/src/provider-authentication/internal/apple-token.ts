import { Clock, DateTime, Effect, Option, Redacted, Schema } from "effect";
import type { HttpClient } from "effect/http";
import { createLocalJWKSet, errors, jwtVerify } from "jose";
import { AppleSigningKeysHttp } from "~/outbound-http/operations";
import type { AppleIdentityToken } from "~/provider-authentication/declarations";
import { ProviderVerificationFailure, type VerifiedProviderIdentity } from "./token-contract";

export const appleIssuer = "https://appleid.apple.com";

const successStatus = 200;

const millisecondsPerSecond = 1000;

const maximumSubjectLength = 255;

const maximumEmailLength = 320;

const SigningKeys = Schema.Struct({
  keys: Schema.Array(
    Schema.Struct({
      kty: Schema.Literal("RSA"),
      n: Schema.String,
      e: Schema.String,
      kid: Schema.String,
      alg: Schema.optionalKey(Schema.String),
      use: Schema.optionalKey(Schema.String),
    })
  ),
});

const Claims = Schema.Struct({
  iss: Schema.Literal(appleIssuer),
  sub: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(maximumSubjectLength)),
  nonce: Schema.String,
  iat: Schema.Int,
  exp: Schema.Int,
  email: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(maximumEmailLength))),
});

const failed = (reason: ProviderVerificationFailure["reason"]): ProviderVerificationFailure =>
  new ProviderVerificationFailure({ reason, cause: Option.none() });

const isJwtExpired = Schema.is(Schema.instanceOf(errors.JWTExpired));

const isJwtClaimValidationFailed = Schema.is(Schema.instanceOf(errors.JWTClaimValidationFailed));

const isJwksNoMatchingKey = Schema.is(Schema.instanceOf(errors.JWKSNoMatchingKey));

const isSignatureInvalid = Schema.is(Schema.instanceOf(errors.JWSSignatureVerificationFailed));

const claimFailures = new Map<string, ProviderVerificationFailure["reason"]>([
  ["aud", "audience_mismatch"],
  ["iss", "issuer_mismatch"],
]);

const tokenFailure = (failure: unknown): ProviderVerificationFailure => {
  if (isJwtExpired(failure)) return failed("token_expired");

  if (isJwtClaimValidationFailed(failure)) {
    return failed(claimFailures.get(failure.claim) ?? "claims_invalid");
  }

  if (isJwksNoMatchingKey(failure)) return failed("signing_key_unmatched");

  return failed(isSignatureInvalid(failure) ? "signature_invalid" : "token_verification_failed");
};

const signingKeys = Effect.gen(function* () {
  const http = yield* AppleSigningKeysHttp.make;
  const response = yield* http.signingKeys;

  if (response.status !== successStatus) return yield* Effect.fail("refused" as const);

  const decoded = yield* Schema.decodeEffect(Schema.fromJsonString(SigningKeys))(
    new TextDecoder().decode(response.body)
  );

  return createLocalJWKSet({ keys: [...decoded.keys] });
}).pipe(Effect.mapError(() => failed("signing_keys_failed")));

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
    catch: tokenFailure,
  });

  const claims = yield* Schema.decodeUnknownEffect(Claims)(verified.payload).pipe(
    Effect.mapError(() => failed("claims_invalid"))
  );

  if (claims.nonce !== nonce) return yield* failed("nonce_mismatch");

  if (claims.iat * millisecondsPerSecond > current) return yield* failed("issued_in_future");

  return {
    issuer: appleIssuer,
    subject: claims.sub,
    contactEmail: Option.fromUndefinedOr(claims.email),
    expiresAtMs: claims.exp * millisecondsPerSecond,
  };
});
