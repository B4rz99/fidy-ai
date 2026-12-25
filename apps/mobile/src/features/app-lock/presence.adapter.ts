import { Effect, Option, Schema } from "effect";
import { AppState, DeviceEventEmitter } from "react-native";
import { Presence, decidePresence } from "./contract";
import { AppLockModel } from "./model";

const presenceOf = Schema.decodeUnknownOption(Presence);

const topActivityChanged = "topResumedActivityChanged";

const androidActivity = { isTop: true };

DeviceEventEmitter.addListener(topActivityChanged, (isTop: boolean) => {
  androidActivity.isTop = isTop;
});

export const followPresence: Effect.Effect<void, never, AppLockModel> = Effect.gen(function* () {
  const model = yield* AppLockModel;
  const run = Effect.runForkWith(yield* Effect.context());

  const follow = (): void => {
    Option.map(presenceOf(AppState.currentState), (status) =>
      run(model.changePresence(decidePresence({ status, isTopActivity: androidActivity.isTop })))
    );
  };

  AppState.addEventListener("change", follow);
  DeviceEventEmitter.addListener(topActivityChanged, follow);

  follow();
});
