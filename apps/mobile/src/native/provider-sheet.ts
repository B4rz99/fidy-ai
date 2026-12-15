import { appProviderReturn } from "@fidy/server/client";
import { Effect, Layer } from "effect";
import { dismissAuthSession, openAuthSessionAsync } from "expo-web-browser";
import {
  ProviderSheet,
  SheetDismissed,
  type SheetOutcome,
  SheetReturned,
} from "../features/authentication/contract";
import { failureDiagnostic } from "../transport/diagnostics";

const open = (url: string): Effect.Effect<SheetOutcome> =>
  Effect.callback<SheetOutcome>((resume) => {
    openAuthSessionAsync(url, appProviderReturn, { preferEphemeralSession: true }).then(
      (result) =>
        resume(
          Effect.succeed(
            result.type === "success"
              ? SheetReturned.make({ url: result.url })
              : SheetDismissed.make({})
          )
        ),
      (cause: unknown) =>
        resume(
          Effect.logWarning("The provider sheet did not open", failureDiagnostic(cause)).pipe(
            Effect.as(SheetDismissed.make({}))
          )
        )
    );

    return Effect.sync(dismissAuthSession);
  });

export const nativeProviderSheet: Layer.Layer<ProviderSheet> = Layer.succeed(
  ProviderSheet,
  ProviderSheet.of({ open })
);
