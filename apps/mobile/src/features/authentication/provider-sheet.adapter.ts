import { appProviderReturn } from "@fidy/server/client";
import { Effect, Layer } from "effect";
import { dismissAuthSession, openAuthSessionAsync } from "expo-web-browser";
import {
  NativeActionFailed,
  ProviderSheet,
  SheetDismissed,
  type SheetOutcome,
  SheetReturned,
} from "./contract";

const open = (url: string): Effect.Effect<SheetOutcome, NativeActionFailed> =>
  Effect.callback<SheetOutcome, NativeActionFailed>((resume) => {
    openAuthSessionAsync(url, appProviderReturn, { preferEphemeralSession: true }).then(
      (result) =>
        resume(
          Effect.succeed(
            result.type === "success"
              ? SheetReturned.make({ url: result.url })
              : SheetDismissed.make({})
          )
        ),
      () => resume(Effect.fail(NativeActionFailed.make({})))
    );

    return Effect.sync(dismissAuthSession);
  });

export const nativeProviderSheet: Layer.Layer<ProviderSheet> = Layer.succeed(
  ProviderSheet,
  ProviderSheet.of({ open })
);
