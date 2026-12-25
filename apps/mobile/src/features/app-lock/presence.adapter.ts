import { Effect, Layer, Option, Schema } from "effect";
import { AppState, type AppStateStatus } from "react-native";
import { Presence } from "./contract";
import { AppLockModel } from "./model";

const presenceOf = Schema.decodeUnknownOption(Presence);

export const nativePresence: Layer.Layer<never, never, AppLockModel> = Layer.effectDiscard(
  Effect.gen(function* () {
    const model = yield* AppLockModel;
    const run = Effect.runForkWith(yield* Effect.context());

    const follow = (status: AppStateStatus): void => {
      Option.map(presenceOf(status), (presence) => run(model.changePresence(presence)));
    };

    yield* Effect.acquireRelease(
      Effect.sync(() => AppState.addEventListener("change", follow)),
      (subscription) => Effect.sync(() => subscription.remove())
    );
  })
);
