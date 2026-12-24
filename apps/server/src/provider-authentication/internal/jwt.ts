import { DateTime, Effect, Option, Schema } from "effect";
import { type JWTPayload, createLocalJWKSet, errors, jwtVerify } from "jose";
import { ProviderVerificationFailure } from "./token-contract";

export const maximumSubjectLength = 255;

export const maximumEmailLength = 320;

const millisecondsPerSecond = 1000;

const isJwtExpired = Schema.is(Schema.instanceOf(errors.JWTExpired));

const isJwtClaimValidationFailed = Schema.is(Schema.instanceOf(errors.JWTClaimValidationFailed));

const isJwksNoMatchingKey = Schema.is(Schema.instanceOf(errors.JWKSNoMatchingKey));

const isSignatureInvalid = Schema.is(Schema.instanceOf(errors.JWSSignatureVerificationFailed));

const claimFailures = new Map<string, ProviderVerificationFailure["reason"]>([
  ["aud", "audience_mismatch"],
  ["iss", "issuer_mismatch"],
]);

export const verificationRefusal = (
  reason: ProviderVerificationFailure["reason"]
): ProviderVerificationFailure => new ProviderVerificationFailure({ reason, cause: Option.none() });

const jwtVerificationFailure = (failure: unknown): ProviderVerificationFailure => {
  if (isJwtExpired(failure)) return verificationRefusal("token_expired");

  if (isJwtClaimValidationFailed(failure)) {
    return verificationRefusal(claimFailures.get(failure.claim) ?? "claims_invalid");
  }

  if (isJwksNoMatchingKey(failure)) return verificationRefusal("signing_key_unmatched");

  return verificationRefusal(
    isSignatureInvalid(failure) ? "signature_invalid" : "token_verification_failed"
  );
};

const SigningKeys = Schema.Struct({
  keys: Schema.Array(
    Schema.Struct({
      kty: Schema.Literal("RSA"),
      n: Schema.String,
      e: Schema.String,
      kid: Schema.optionalKey(Schema.String),
      alg: Schema.optionalKey(Schema.String),
      use: Schema.optionalKey(Schema.String),
      key_ops: Schema.String.pipe(Schema.Array, Schema.optionalKey),
    })
  ),
});

export const signingKeySet = (
  body: Uint8Array
): Effect.Effect<ReturnType<typeof createLocalJWKSet>, Schema.SchemaError> =>
  Schema.decodeEffect(Schema.fromJsonString(SigningKeys))(new TextDecoder().decode(body)).pipe(
    Effect.map((decoded) =>
      createLocalJWKSet({
        keys: decoded.keys.map((key) => ({
          ...key,
          key_ops: key.key_ops === undefined ? undefined : [...key.key_ops],
        })),
      })
    )
  );

export const verifySignedToken = ({
  token,
  keys,
  issuer,
  audience,
  current,
}: Readonly<{
  token: string;
  keys: ReturnType<typeof createLocalJWKSet>;
  issuer: string | Array<string>;
  audience: string;
  current: number;
}>): Effect.Effect<JWTPayload, ProviderVerificationFailure> =>
  Effect.tryPromise({
    try: () =>
      jwtVerify(token, keys, {
        issuer,
        audience,
        algorithms: ["RS256"],
        requiredClaims: ["iss", "sub", "aud", "exp", "iat", "nonce"],
        clockTolerance: 0,
        currentDate: DateTime.toDateUtc(DateTime.makeUnsafe(current)),
      }),
    catch: jwtVerificationFailure,
  }).pipe(Effect.map(({ payload }) => payload));

export const checkIssuance = ({
  nonce,
  issuedAt,
  expectedNonce,
  current,
}: Readonly<{
  nonce: string;
  issuedAt: number;
  expectedNonce: string;
  current: number;
}>): Effect.Effect<void, ProviderVerificationFailure> => {
  if (nonce !== expectedNonce) return Effect.fail(verificationRefusal("nonce_mismatch"));

  return issuedAt * millisecondsPerSecond > current
    ? Effect.fail(verificationRefusal("issued_in_future"))
    : Effect.void;
};
