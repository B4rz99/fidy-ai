import { Effect } from "effect";
import { Hex } from "effect/encoding";
import { Sha256Digest } from "../../../src/core/consent/contract";
import { WhatsAppConnectCode } from "../../../src/shell/onboarding/contract";
import { digestBytes } from "../../secret-material/operations";

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

const codeLength = 26;

export const connectionLifetimeMs = 600_000;

export const sampleConnectCode = (): WhatsAppConnectCode =>
  WhatsAppConnectCode.make(
    Array.from(crypto.getRandomValues(new Uint8Array(codeLength)), (byte) =>
      alphabet.charAt(byte % alphabet.length)
    ).join("")
  );

export const connectCodeDigest = Effect.fn(function* (code: WhatsAppConnectCode) {
  return Sha256Digest.make(Hex.encode(yield* digestBytes(new TextEncoder().encode(code))));
});
