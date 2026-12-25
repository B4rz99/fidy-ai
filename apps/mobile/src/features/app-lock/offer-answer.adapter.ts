import { Effect, Layer } from "effect";
import * as SecureStore from "expo-secure-store";
import { OfferAnswer } from "./contract";

const declinedKey = "fidy.unlock-offer-declined";

const reported = (cause: unknown): Effect.Effect<void> =>
  Effect.logWarning("The answer to the unlock offer was not stored", cause);

export const nativeOfferAnswer: Layer.Layer<OfferAnswer> = Layer.succeed(
  OfferAnswer,
  OfferAnswer.of({
    declined: Effect.tryPromise(() => SecureStore.getItemAsync(declinedKey)).pipe(
      Effect.map((stored) => stored !== null),
      Effect.tapError(reported),
      Effect.orElseSucceed(() => false)
    ),
    remember: (declined) =>
      Effect.tryPromise(() =>
        declined
          ? SecureStore.setItemAsync(declinedKey, "declined")
          : SecureStore.deleteItemAsync(declinedKey)
      ).pipe(Effect.catch(reported)),
  })
);
