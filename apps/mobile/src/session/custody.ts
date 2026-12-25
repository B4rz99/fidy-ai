import { Context, Effect, Layer, Option, Ref, Semaphore } from "effect";
import { BearerSource } from "@/transport/http";
import { SessionFailure } from "./contract";
import { SecureStorage, type StoredBearer, type StoredSession } from "./secure-storage";

export type Gate = "Missing" | "Off" | "Open" | "Closed";

export class BearerCustody extends Context.Service<
  BearerCustody,
  {
    readonly storedIgnoringGate: Effect.Effect<Option.Option<StoredBearer>, SessionFailure>;
    readonly usable: Effect.Effect<Option.Option<StoredBearer>>;
    readonly gate: Effect.Effect<Gate>;
    readonly keep: (bearer: StoredBearer) => Effect.Effect<void, SessionFailure>;
    readonly discard: Effect.Effect<void>;
    readonly setProtection: (isProtected: boolean) => Effect.Effect<void, SessionFailure>;
    readonly openGate: Effect.Effect<void>;
    readonly closeGate: Effect.Effect<void>;
  }
>()("@fidy/mobile/session/custody/BearerCustody") {
  static readonly make = Effect.gen(function* () {
    const storage = yield* SecureStorage;
    const passed = yield* Ref.make(false);
    const serial = (yield* Semaphore.make(1)).withPermit;
    const readable = Effect.orElseSucceed(storage.read, () => Option.none<StoredSession>());

    return BearerCustody.of({
      storedIgnoringGate: storage.read.pipe(
        Effect.map(Option.map(({ bearer }) => bearer)),
        Effect.withSpan("BearerCustody.storedIgnoringGate")
      ),
      usable: Effect.gen(function* () {
        const session = yield* readable;
        const open = yield* Ref.get(passed);

        return session.pipe(
          Option.filter(({ isProtected }) => open || !isProtected),
          Option.map(({ bearer }) => bearer)
        );
      }).pipe(Effect.withSpan("BearerCustody.usable")),
      gate: serial(
        Effect.gen(function* () {
          const session = yield* readable;

          if (Option.isNone(session)) return "Missing" as const;

          if (!session.value.isProtected) return "Off" as const;

          return (yield* Ref.get(passed)) ? ("Open" as const) : ("Closed" as const);
        })
      ).pipe(Effect.withSpan("BearerCustody.gate")),
      keep: (bearer) =>
        passed.pipe(
          Ref.set(false),
          Effect.andThen(storage.write({ bearer, isProtected: false })),
          serial,
          Effect.withSpan("BearerCustody.keep")
        ),
      discard: storage.remove.pipe(
        Effect.andThen(Ref.set(passed, false)),
        serial,
        Effect.withSpan("BearerCustody.discard")
      ),
      setProtection: (isProtected) =>
        serial(
          Effect.gen(function* () {
            const session = yield* storage.read;

            if (Option.isNone(session)) {
              return yield* SessionFailure.make({ reason: "SignedOut" });
            }

            yield* Ref.set(passed, true);
            yield* storage.write({ bearer: session.value.bearer, isProtected });
          })
        ).pipe(Effect.withSpan("BearerCustody.setProtection")),
      openGate: Ref.set(passed, true),
      closeGate: Ref.set(passed, false),
    });
  });

  static readonly layer = Layer.effect(this, this.make);

  static readonly supplyingTransport: Layer.Layer<
    BearerCustody | BearerSource,
    never,
    SecureStorage
  > = Layer.effect(
    BearerSource,
    Effect.gen(function* () {
      const { usable } = yield* BearerCustody;

      return BearerSource.of({ read: usable });
    })
  ).pipe(Layer.provideMerge(this.layer));
}
