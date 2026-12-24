import { Effect, Layer, Redacted, Schema } from "effect";
import { AppleAuthenticationScope, signInAsync } from "expo-apple-authentication";
import { failureDiagnostic } from "@/transport/diagnostics";
import {
  type AppleOutcome,
  AppleSignIn,
  AppleSigned,
  NativeActionFailed,
  SheetDismissed,
} from "./contract";

const isCancellation = Schema.is(Schema.Struct({ code: Schema.Literal("ERR_REQUEST_CANCELED") }));

const signIn = (nonce: string): Effect.Effect<AppleOutcome, NativeActionFailed> =>
  Effect.tryPromise(() =>
    signInAsync({ requestedScopes: [AppleAuthenticationScope.EMAIL], nonce })
  ).pipe(
    Effect.flatMap(({ identityToken }) =>
      identityToken === null
        ? Effect.logWarning("The Apple sheet returned no identity token").pipe(
            Effect.andThen(Effect.fail(NativeActionFailed.make({})))
          )
        : Effect.succeed<AppleOutcome>(
            AppleSigned.make({ identityToken: Redacted.make(identityToken) })
          )
    ),
    Effect.catchTag("UnknownError", ({ cause }) =>
      isCancellation(cause)
        ? Effect.succeed(SheetDismissed.make({}))
        : Effect.logWarning("The Apple sheet failed", failureDiagnostic(cause)).pipe(
            Effect.andThen(Effect.fail(NativeActionFailed.make({})))
          )
    )
  );

export const nativeAppleSignIn: Layer.Layer<AppleSignIn> = Layer.succeed(
  AppleSignIn,
  AppleSignIn.of({ signIn })
);
