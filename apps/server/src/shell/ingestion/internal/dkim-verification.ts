import { Array as Arr, Effect, Option, Schema } from "effect";
import { constFalse } from "effect/Function";
import type { DkimKeyLookupService, OutboundHttpFailure } from "~/shell/outbound-http/contract";
import type { DkimVerification, EmailAuthenticationClaim } from "~/core/ingestion/contract";
import { parseDkimPublicKey } from "~/core/ingestion/operations";

const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" } as const;

const minimumModulusBits = 1024;

const RsaKeyAlgorithm = Schema.Struct({ modulusLength: Schema.Int });

const sameBytes = (left: Uint8Array, right: Uint8Array): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index]);

const importedKey = (spki: Uint8Array): Effect.Effect<Option.Option<CryptoKey>> =>
  Effect.option(
    Effect.tryPromise(() =>
      crypto.subtle.importKey("spki", Uint8Array.from(spki), algorithm, false, ["verify"])
    ).pipe(Effect.tapError(Effect.logDebug))
  ).pipe(
    Effect.map(
      Option.filter((key) =>
        Option.exists(
          Schema.decodeUnknownOption(RsaKeyAlgorithm)(key.algorithm),
          (rsa) => rsa.modulusLength >= minimumModulusBits
        )
      )
    )
  );

const signatureVerifies = (
  verification: DkimVerification,
  record: string
): Effect.Effect<boolean> =>
  Option.match(parseDkimPublicKey(record), {
    onNone: () => Effect.succeed(false),
    onSome: (spki) =>
      Effect.flatMap(importedKey(spki), (key) =>
        Option.match(key, {
          onNone: () => Effect.succeed(false),
          onSome: (publicKey) =>
            Effect.tryPromise(() =>
              crypto.subtle.verify(
                algorithm,
                publicKey,
                Uint8Array.from(verification.signature),
                Uint8Array.from(verification.signedData)
              )
            ).pipe(Effect.tapError(Effect.logDebug), Effect.orElseSucceed(constFalse)),
        })
      ),
  });

const verifies = (
  verification: DkimVerification,
  lookup: DkimKeyLookupService
): Effect.Effect<boolean, OutboundHttpFailure> =>
  Effect.gen(function* () {
    const bodyHash = new Uint8Array(
      yield* Effect.tryPromise(() =>
        crypto.subtle.digest("SHA-256", Uint8Array.from(verification.canonicalBody))
      ).pipe(Effect.orDie)
    );

    if (!sameBytes(bodyHash, verification.bodyHash)) return false;

    const records = yield* lookup.txt(`${verification.selector}._domainkey.${verification.domain}`);

    return yield* Effect.reduce(records, constFalse, (verified, record) =>
      verified ? Effect.succeed(true) : signatureVerifies(verification, record)
    );
  });

export const verifyEmailAuthentication = ({
  claim,
  lookup,
}: Readonly<{
  claim: EmailAuthenticationClaim;
  lookup: DkimKeyLookupService;
}>): Effect.Effect<boolean, OutboundHttpFailure> =>
  Effect.reduce(Arr.fromIterable(claim.verifications), constFalse, (verified, verification) =>
    verified ? Effect.succeed(true) : verifies(verification, lookup)
  );
