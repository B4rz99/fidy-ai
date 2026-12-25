import { Effect, Layer, Option, Schema } from "effect";
import * as SecureStore from "expo-secure-store";
import { SessionFailure } from "./contract";
import { SecureStorage, StoredSession } from "./secure-storage";
import { failureDiagnostic } from "@/transport/diagnostics";

const sessionKey = "fidy.websession";

const keychain: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

const StoredValue = Schema.fromJsonString(StoredSession);

const decodeSession = Schema.decodeUnknownOption(StoredValue);

const unavailable = (): SessionFailure => SessionFailure.make({ reason: "Unavailable" });

const reportedFailure =
  (operation: string) =>
  (failure: unknown): Effect.Effect<void> =>
    Effect.logError(`Secure storage ${operation} failed`, failureDiagnostic(failure));

export const nativeSecureStorage: Layer.Layer<SecureStorage> = Layer.succeed(
  SecureStorage,
  SecureStorage.of({
    read: Effect.tryPromise(() => SecureStore.getItemAsync(sessionKey, keychain)).pipe(
      Effect.map((stored) => Option.flatMap(Option.fromNullishOr(stored), decodeSession)),
      Effect.tapError(reportedFailure("read")),
      Effect.mapError(unavailable)
    ),
    write: (session) =>
      Schema.encodeEffect(StoredValue)(session).pipe(
        Effect.flatMap((value) =>
          Effect.tryPromise(() => SecureStore.setItemAsync(sessionKey, value, keychain))
        ),
        Effect.tapError(reportedFailure("write")),
        Effect.mapError(unavailable)
      ),
    remove: Effect.tryPromise(() => SecureStore.deleteItemAsync(sessionKey, keychain)).pipe(
      Effect.catch(reportedFailure("removal"))
    ),
  })
);
