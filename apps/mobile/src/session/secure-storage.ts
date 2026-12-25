import type { AuthenticatedAppPairing } from "@fidy/server/client";
import { Context, Effect, Layer, Option, Ref } from "effect";
import type { SessionFailure } from "./contract";

export type StoredBearer = AuthenticatedAppPairing["session"];

export type StoredSession = Readonly<{ bearer: StoredBearer; gated: boolean }>;

export class SecureStorage extends Context.Service<
  SecureStorage,
  {
    readonly read: Effect.Effect<Option.Option<StoredSession>>;
    readonly write: (session: StoredSession) => Effect.Effect<void, SessionFailure>;
    readonly remove: Effect.Effect<void>;
  }
>()("@fidy/mobile/session/secure-storage/SecureStorage") {
  static readonly makeMemory = Effect.gen(function* () {
    const slot = yield* Ref.make(Option.none<StoredSession>());

    return SecureStorage.of({
      read: Ref.get(slot),
      write: (session) => Ref.set(slot, Option.some(session)),
      remove: Ref.set(slot, Option.none()),
    });
  });

  static readonly memory = Layer.effect(this, this.makeMemory);
}
