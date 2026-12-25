import { AuthenticatedAppPairing } from "@fidy/server/client";
import { Effect, Layer, Option, Schema } from "effect";
import * as SecureStore from "expo-secure-store";
import { SessionFailure } from "./contract";
import { SecureStorage } from "./secure-storage";
import { failureDiagnostic } from "@/transport/diagnostics";

const sessionKey = "fidy.websession";

const keychain: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

const StoredValue = Schema.fromJsonString(
  Schema.Struct({ bearer: AuthenticatedAppPairing.fields.session, gated: Schema.Boolean })
);

const decodeSession = Schema.decodeUnknownOption(StoredValue);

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
      Effect.orElseSucceed(Option.none)
    ),
    write: (session) =>
      Schema.encodeEffect(StoredValue)(session).pipe(
        Effect.flatMap((value) =>
          Effect.tryPromise(() => SecureStore.setItemAsync(sessionKey, value, keychain))
        ),
        Effect.tapError(reportedFailure("write")),
        Effect.mapError(() => SessionFailure.make({ reason: "Unavailable" }))
      ),
    remove: Effect.tryPromise(() => SecureStore.deleteItemAsync(sessionKey, keychain)).pipe(
      Effect.catch(reportedFailure("removal"))
    ),
  })
);
