import { Effect } from "effect";
import { bridgePort } from "../bridge/protocol";
import type { BridgeServices } from "../bridge/remote";
import { developmentHost } from "./development-host";

export const developmentBridge: Effect.Effect<void, never, BridgeServices> = __DEV__
  ? Effect.tryPromise(() => import("../bridge/remote")).pipe(
      Effect.flatMap(({ runBridge }) => runBridge(`ws://${developmentHost}:${bridgePort}`)),
      Effect.catch((cause) => Effect.logError("The development bridge did not load", cause))
    )
  : Effect.void;
