import { Effect } from "effect";
import { validateAppleToken } from "./apple-token";
import { validateGoogleToken } from "./google-token";
import { validateMicrosoftToken } from "./microsoft-token";
import type { Validation } from "./token-contract";

export const validateProviderToken = Effect.fn("validateProviderToken")(function* (
  evidence: Validation
) {
  if (evidence.provider === "google") return yield* validateGoogleToken(evidence);

  if (evidence.provider === "microsoft") return yield* validateMicrosoftToken(evidence);

  return yield* validateAppleToken(evidence);
});
