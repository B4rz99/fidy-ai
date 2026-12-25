import { Context, Effect, Layer, Option, Ref, Semaphore } from "effect";
import { BearerSource } from "@/transport/http";
import { SessionFailure } from "./contract";
import { SecureStorage, type StoredBearer } from "./secure-storage";

export class BearerCustody extends Context.Service<
  BearerCustody,
  {
    readonly stored: Effect.Effect<Option.Option<StoredBearer>>;
    readonly usable: Effect.Effect<Option.Option<StoredBearer>>;
    readonly gated: Effect.Effect<boolean>;
    readonly keep: (bearer: StoredBearer) => Effect.Effect<void, SessionFailure>;
    readonly discard: Effect.Effect<void>;
    readonly setGated: (gated: boolean) => Effect.Effect<void, SessionFailure>;
    readonly openGate: Effect.Effect<void>;
    readonly closeGate: Effect.Effect<void>;
  }
>()("@fidy/mobile/session/custody/BearerCustody") {
  static readonly make = Effect.gen(function* () {
    const storage = yield* SecureStorage;
    const passed = yield* Ref.make(false);
    const serial = (yield* Semaphore.make(1)).withPermit;

    return BearerCustody.of({
      stored: storage.read.pipe(
        Effect.map(Option.map(({ bearer }) => bearer)),
        Effect.withSpan("BearerCustody.stored")
      ),
      usable: Effect.gen(function* () {
        const session = yield* storage.read;
        const open = yield* Ref.get(passed);

        return session.pipe(
          Option.filter(({ gated }) => open || !gated),
          Option.map(({ bearer }) => bearer)
        );
      }).pipe(Effect.withSpan("BearerCustody.usable")),
      gated: storage.read.pipe(
        Effect.map(Option.exists(({ gated }) => gated)),
        Effect.withSpan("BearerCustody.gated")
      ),
      keep: (bearer) =>
        passed.pipe(
          Ref.set(false),
          Effect.andThen(storage.write({ bearer, gated: false })),
          serial,
          Effect.withSpan("BearerCustody.keep")
        ),
      discard: storage.remove.pipe(
        Effect.andThen(Ref.set(passed, false)),
        serial,
        Effect.withSpan("BearerCustody.discard")
      ),
      setGated: (gated) =>
        serial(
          Effect.gen(function* () {
            const session = yield* storage.read;

            if (Option.isNone(session)) {
              return yield* SessionFailure.make({ reason: "SignedOut" });
            }

            yield* Ref.set(passed, true);
            yield* storage.write({ bearer: session.value.bearer, gated });
          })
        ),
      openGate: Ref.set(passed, true),
      closeGate: Ref.set(passed, false),
    });
  });

  static readonly layer = Layer.effect(this, this.make);

  static readonly bearerSource = Layer.effect(
    BearerSource,
    Effect.gen(function* () {
      const { usable } = yield* BearerCustody;

      return BearerSource.of({ read: usable });
    })
  );
}
