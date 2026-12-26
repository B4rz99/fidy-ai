import { AuthenticatedAppPairing } from "@fidy/server/client";
import { Context, Effect, Layer, Option, Ref, Schema } from "effect";
import type { SessionFailure } from "./contract";

export type StoredBearer = AuthenticatedAppPairing["session"];

export const StoredSession = Schema.Struct({
  bearer: AuthenticatedAppPairing.fields.session,
  isProtected: Schema.Boolean,
  outbox: Schema.Array(Schema.String),
});

export type StoredSession = typeof StoredSession.Type;

export class SecureStorage extends Context.Service<
  SecureStorage,
  {
    readonly read: Effect.Effect<Option.Option<StoredSession>, SessionFailure>;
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
