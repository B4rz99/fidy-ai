import { Effect, Option, Schema } from "effect";
import { AppState } from "react-native";
import { Presence } from "./contract";
import { AppLockModel } from "./model";

const presenceOf = Schema.decodeUnknownOption(Presence);

export const followPresence: Effect.Effect<never, never, AppLockModel> = Effect.gen(function* () {
  const model = yield* AppLockModel;
  const run = Effect.runForkWith(yield* Effect.context());

  const follow = (status: unknown): void => {
    Option.map(presenceOf(status), (presence) => run(model.changePresence(presence)));
  };

  yield* Effect.acquireRelease(
    Effect.sync(() => AppState.addEventListener("change", follow)),
    (subscription) => Effect.sync(() => subscription.remove())
  );

  follow(AppState.currentState);

  return yield* Effect.never;
}).pipe(Effect.scoped);
