import type { AuthenticatedAppPairing } from "@fidy/server/client";
import { Context, Effect, Layer, Option, Ref } from "effect";
import { BearerSource } from "../transport/http";
import type { SessionFailure } from "./contract";

export type StoredBearer = AuthenticatedAppPairing["session"];

export class SecureStorage extends Context.Service<
  SecureStorage,
  {
    readonly read: Effect.Effect<Option.Option<StoredBearer>>;
    readonly write: (bearer: StoredBearer) => Effect.Effect<void, SessionFailure>;
    readonly remove: Effect.Effect<void>;
  }
>()("@fidy/mobile/session/secure-storage/SecureStorage") {
  static readonly makeMemory = Effect.gen(function* () {
    const slot = yield* Ref.make(Option.none<StoredBearer>());

    return SecureStorage.of({
      read: Ref.get(slot),
      write: (bearer) => Ref.set(slot, Option.some(bearer)),
      remove: Ref.set(slot, Option.none()),
    });
  });

  static readonly memory = Layer.effect(this, this.makeMemory);

  static readonly bearerSource = Layer.effect(
    BearerSource,
    Effect.gen(function* () {
      const { read } = yield* SecureStorage;

      return BearerSource.of({ read });
    })
  );
}
