import { Effect, Layer } from "effect";
import { Linking } from "react-native";
import { NativeActionFailed } from "./contract";
import { WhatsApp } from "./whatsapp";

export const nativeWhatsApp: Layer.Layer<WhatsApp> = Layer.succeed(
  WhatsApp,
  WhatsApp.of({
    open: (url) =>
      Effect.tryPromise({
        try: () => Linking.openURL(url),
        catch: () => NativeActionFailed.make({}),
      }).pipe(Effect.asVoid),
  })
);
