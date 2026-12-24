import { Effect, Layer, Redacted } from "effect";
import { setStringAsync } from "expo-clipboard";
import { openBrowserAsync } from "expo-web-browser";
import { ExternalPage, NativeActionFailed, RecoveryClipboard } from "./contract";

const failed = (): NativeActionFailed => NativeActionFailed.make({});

export const nativeExternalPage: Layer.Layer<ExternalPage> = Layer.succeed(
  ExternalPage,
  ExternalPage.of({
    open: (url) =>
      Effect.tryPromise({ try: () => openBrowserAsync(url), catch: failed }).pipe(Effect.asVoid),
  })
);

export const nativeRecoveryClipboard: Layer.Layer<RecoveryClipboard> = Layer.succeed(
  RecoveryClipboard,
  RecoveryClipboard.of({
    copy: (code) =>
      Effect.tryPromise({
        try: () => code.pipe(Redacted.value, setStringAsync),
        catch: failed,
      }).pipe(Effect.asVoid),
  })
);
