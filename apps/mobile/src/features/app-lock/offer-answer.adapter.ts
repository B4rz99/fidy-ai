import { Effect, Layer } from "effect";
import * as SecureStore from "expo-secure-store";
import { failureDiagnostic } from "@/transport/diagnostics";
import { OfferAnswer } from "./contract";

const declinedKey = "fidy.unlock-offer-declined";

const onThisPhone: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

const reportedFailure =
  (operation: string) =>
  (failure: unknown): Effect.Effect<void> =>
    Effect.logWarning(
      `The answer to the unlock offer was not ${operation}`,
      failureDiagnostic(failure)
    );

export const nativeOfferAnswer: Layer.Layer<OfferAnswer> = Layer.succeed(
  OfferAnswer,
  OfferAnswer.of({
    declined: Effect.tryPromise(() => SecureStore.getItemAsync(declinedKey, onThisPhone)).pipe(
      Effect.map((stored) => stored !== null),
      Effect.tapError(reportedFailure("read")),
      Effect.orElseSucceed(() => false)
    ),
    decline: Effect.tryPromise(() =>
      SecureStore.setItemAsync(declinedKey, "declined", onThisPhone)
    ).pipe(Effect.catch(reportedFailure("stored"))),
  })
);
