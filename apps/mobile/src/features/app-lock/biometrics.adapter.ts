import { Effect, Layer } from "effect";
import * as LocalAuthentication from "expo-local-authentication";
import { Platform } from "react-native";
import { failureDiagnostic } from "@/transport/diagnostics";
import { Biometrics, type BiometryKind, type ConfirmationPurpose, Unconfirmed } from "./contract";

const dismissals: ReadonlySet<LocalAuthentication.LocalAuthenticationError> = new Set([
  "user_cancel",
  "system_cancel",
  "app_cancel",
]);

const answered = <A>(ask: () => Promise<A>, otherwise: A): Effect.Effect<A> =>
  Effect.tryPromise(ask).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("The phone's biometrics did not answer", failureDiagnostic(cause)).pipe(
        Effect.as(otherwise)
      )
    )
  );

const appleKind = answered(LocalAuthentication.supportedAuthenticationTypesAsync, []).pipe(
  Effect.map((types): BiometryKind =>
    types.includes(LocalAuthentication.AuthenticationType.FINGERPRINT) ? "touch-id" : "face-id"
  )
);

const strongEnrolled = answered(
  LocalAuthentication.getEnrolledLevelAsync,
  LocalAuthentication.SecurityLevel.NONE
).pipe(Effect.map((level) => level === LocalAuthentication.SecurityLevel.BIOMETRIC_STRONG));

const promptMessage: Readonly<Record<ConfirmationPurpose, string>> = {
  Unlock: "Desbloquea Fidy",
  ChangeSetting: "Confirma que eres tú",
};

const refusal = (
  error: LocalAuthentication.LocalAuthenticationError
): Effect.Effect<never, Unconfirmed> =>
  dismissals.has(error)
    ? Effect.fail(Unconfirmed.make({ reason: "Cancelled" }))
    : Effect.logInfo("The phone did not confirm the User", { code: error.split(":")[0] }).pipe(
        Effect.andThen(Effect.fail(Unconfirmed.make({ reason: "Failed" })))
      );

const confirm = (purpose: ConfirmationPurpose): Effect.Effect<void, Unconfirmed> =>
  Effect.tryPromise(() =>
    LocalAuthentication.authenticateAsync({
      promptMessage: promptMessage[purpose],
      cancelLabel: "Cancelar",
      fallbackLabel: "",
      disableDeviceFallback: true,
      biometricsSecurityLevel: "strong",
    })
  ).pipe(
    Effect.tapError((cause) =>
      Effect.logWarning("The biometric prompt did not open", failureDiagnostic(cause))
    ),
    Effect.mapError(() => Unconfirmed.make({ reason: "Failed" })),
    Effect.flatMap((result) => (result.success ? Effect.void : refusal(result.error)))
  );

const dismissPrompt = answered(LocalAuthentication.cancelAuthenticate, undefined);

export const nativeBiometrics: Layer.Layer<Biometrics> = Layer.succeed(
  Biometrics,
  Biometrics.of(
    Platform.OS === "android"
      ? {
          kind: Effect.succeed("fingerprint"),
          enrolled: strongEnrolled,
          confirm: (purpose) => Effect.onInterrupt(confirm(purpose), () => dismissPrompt),
        }
      : {
          kind: appleKind,
          enrolled: answered(LocalAuthentication.isEnrolledAsync, false),
          confirm,
        }
  )
);
