import { Effect, Option, Schema } from "effect";
import { AppState, DeviceEventEmitter } from "react-native";
import { Presence, decidePresence } from "./contract";
import { AppLockModel } from "./model";

const presenceOf = Schema.decodeUnknownOption(Presence);

const activityFrontChanged = "activityFrontChanged";

const androidActivity = { isInFront: true };

DeviceEventEmitter.addListener(activityFrontChanged, (isInFront: boolean) => {
  androidActivity.isInFront = isInFront;
});

export const followPresence: Effect.Effect<void, never, AppLockModel> = Effect.gen(function* () {
  const model = yield* AppLockModel;
  const run = Effect.runForkWith(yield* Effect.context());

  const follow = (): void => {
    Option.map(presenceOf(AppState.currentState), (status) =>
      run(
        model.changePresence(
          decidePresence({ status, isActivityInFront: androidActivity.isInFront })
        )
      )
    );
  };

  AppState.addEventListener("change", follow);
  DeviceEventEmitter.addListener(activityFrontChanged, follow);

  follow();
});
