import { AuthenticatedAppPairing } from "@fidy/server/client";
import { Effect, Layer, Option, Redacted, Schema } from "effect";
import * as SecureStore from "expo-secure-store";
import { SessionFailure } from "../session/contract";
import { SecureStorage } from "../session/secure-storage";
import { failureDiagnostic } from "../transport/diagnostics";

const bearerKey = "fidy.websession";

const keychain: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

const decodeBearer = Schema.decodeUnknownOption(AuthenticatedAppPairing.fields.session);

const reportedFailure =
  (operation: string) =>
  (failure: unknown): Effect.Effect<void> =>
    Effect.logError(`Secure storage ${operation} failed`, failureDiagnostic(failure));

export const nativeSecureStorage: Layer.Layer<SecureStorage> = Layer.succeed(
  SecureStorage,
  SecureStorage.of({
    read: Effect.tryPromise(() => SecureStore.getItemAsync(bearerKey, keychain)).pipe(
      Effect.map((stored) => Option.flatMap(Option.fromNullishOr(stored), decodeBearer)),
      Effect.tapError(reportedFailure("read")),
      Effect.orElseSucceed(Option.none)
    ),
    write: (bearer) =>
      Effect.tryPromise(() =>
        SecureStore.setItemAsync(bearerKey, Redacted.value(bearer), keychain)
      ).pipe(
        Effect.tapError(reportedFailure("write")),
        Effect.mapError(() => SessionFailure.make({ reason: "Unavailable" }))
      ),
    remove: Effect.tryPromise(() => SecureStore.deleteItemAsync(bearerKey, keychain)).pipe(
      Effect.catch(reportedFailure("removal"))
    ),
  })
);
