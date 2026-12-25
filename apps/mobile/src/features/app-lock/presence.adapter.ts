import { Effect, FiberSet, Option, Schema, type Scope } from "effect";
import { AppState, DeviceEventEmitter } from "react-native";
import { Presence } from "./contract";
import { AppLockModel } from "./model";

const presenceOf = Schema.decodeUnknownOption(Presence);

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

  const android = { isTopActivity: true };

  const follow = (status: unknown): void => {
    Option.map(presenceOf(status), (presence) =>
      run(
        model.changePresence(
          presence === "active" && !android.isTopActivity ? "inactive" : presence
        )
      )
    );
  };

  const followTopActivity = (isTopActivity: boolean): void => {
    android.isTopActivity = isTopActivity;
    follow(isTopActivity ? "active" : "inactive");
  };

  yield* listening(() => AppState.addEventListener("change", follow));
  yield* listening(() =>
    DeviceEventEmitter.addListener("topResumedActivityChanged", followTopActivity)
  );

  follow(AppState.currentState);

  return yield* Effect.never;
}).pipe(Effect.scoped);
