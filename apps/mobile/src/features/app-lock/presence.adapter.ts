import { Effect, FiberSet, Option, Schema, type Scope } from "effect";
import { AppState, DeviceEventEmitter } from "react-native";
import { Presence, decidePresence } from "./contract";
import { AppLockModel } from "./model";

const presenceOf = Schema.decodeUnknownOption(Presence);

const topActivityChanged = "topResumedActivityChanged";

const androidActivity = { isTop: true };

DeviceEventEmitter.addListener(topActivityChanged, (isTop: boolean) => {
  androidActivity.isTop = isTop;
});

type Subscription = Readonly<{ remove: () => void }>;

const listening = (
  subscribe: () => Subscription
): Effect.Effect<Subscription, never, Scope.Scope> =>
  Effect.acquireRelease(Effect.sync(subscribe), (subscription) =>
    Effect.sync(() => subscription.remove())
  );

export const followPresence: Effect.Effect<never, never, AppLockModel> = Effect.gen(function* () {
  const model = yield* AppLockModel;
  const run = yield* FiberSet.makeRuntime();

  const follow = (): void => {
    Option.map(presenceOf(AppState.currentState), (status) =>
      run(model.changePresence(decidePresence({ status, isTopActivity: androidActivity.isTop })))
    );
  };

  yield* listening(() => AppState.addEventListener("change", follow));
  yield* listening(() => DeviceEventEmitter.addListener(topActivityChanged, follow));

  follow();

  return yield* Effect.never;
}).pipe(Effect.scoped);
