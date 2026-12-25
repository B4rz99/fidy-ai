import { Clock, Context, DateTime, Duration, Effect, Layer, Option, Ref, Semaphore } from "effect";
import { BearerSource } from "@/transport/http";
import { SessionFailure } from "./contract";
import { SecureStorage, type StoredBearer } from "./secure-storage";

export type Gate = "Missing" | "Off" | "Open" | "Closed";

type Moment = Readonly<{ wall: DateTime.Utc; awake: bigint }>;

type Absence = Readonly<{ since: Moment; allowed: Duration.Duration }>;

const currentMoment: Effect.Effect<Moment> = Effect.all({
  wall: DateTime.now,
  awake: Clock.monotonicTimeNanos,
});

const isTooLong = ({ since, allowed }: Absence, now: Moment): boolean => {
  const reachesLimit = Duration.isGreaterThanOrEqualTo(allowed);

  return (
    DateTime.isLessThan(now.wall, since.wall) ||
    since.wall.pipe(DateTime.distance(now.wall), reachesLimit) ||
    reachesLimit(Duration.nanos(now.awake - since.awake))
  );
};

const makeGate = Effect.gen(function* () {
  const passed = yield* Ref.make(false);
  const absence = yield* Ref.make(Option.none<Absence>());

  const closeWhenAwayTooLong = Effect.gen(function* () {
    const current = yield* Ref.get(absence);

    if (Option.isNone(current) || !isTooLong(current.value, yield* currentMoment)) return false;

    yield* Ref.set(passed, false);

    return true;
  });

  return {
    open: Ref.set(passed, true),
    close: Ref.set(passed, false),
    isOpen: Effect.andThen(closeWhenAwayTooLong, Ref.get(passed)),
    closeWhenAwayTooLong,
    startAbsence: (allowed: Duration.Duration): Effect.Effect<void> =>
      Effect.flatMap(currentMoment, (since) =>
        Ref.update(
          absence,
          Option.orElseSome(() => ({ since, allowed }))
        )
      ),
    endAbsence: absence.pipe(Ref.getAndSet(Option.none()), Effect.map(Option.isSome)),
  };
});

const writeProtection = Effect.fnUntraced(function* (
  storage: SecureStorage["Service"],
  isProtected: boolean
) {
  const session = yield* storage.read;

  if (Option.isNone(session)) {
    yield* Effect.logWarning("There was no stored session to protect");

    return yield* SessionFailure.make({ reason: "SignedOut" });
  }

  yield* storage.write({ bearer: session.value.bearer, isProtected });
});

export class BearerCustody extends Context.Service<
  BearerCustody,
  {
    readonly storedIgnoringGate: Effect.Effect<Option.Option<StoredBearer>, SessionFailure>;
    readonly usable: Effect.Effect<Option.Option<StoredBearer>>;
    readonly gate: Effect.Effect<Gate, SessionFailure>;
    readonly keep: (bearer: StoredBearer) => Effect.Effect<void, SessionFailure>;
    readonly discard: Effect.Effect<void>;
    readonly setProtection: (isProtected: boolean) => Effect.Effect<void, SessionFailure>;
    readonly openGate: Effect.Effect<void>;
    readonly closeGate: Effect.Effect<void>;
    readonly closeGateWhenAwayTooLong: Effect.Effect<boolean>;
    readonly startAbsence: (allowed: Duration.Duration) => Effect.Effect<void>;
    readonly endAbsence: Effect.Effect<boolean>;
  }
>()("@fidy/mobile/session/custody/BearerCustody") {
  static readonly make = Effect.gen(function* () {
    const storage = yield* SecureStorage;
    const gate = yield* makeGate;
    const serial = (yield* Semaphore.make(1)).withPermit;

    return BearerCustody.of({
      storedIgnoringGate: storage.read.pipe(
        Effect.map(Option.map(({ bearer }) => bearer)),
        Effect.withSpan("BearerCustody.storedIgnoringGate")
      ),
      usable: Effect.gen(function* () {
        const session = yield* storage.read;
        const open = yield* gate.isOpen;

        return session.pipe(
          Option.filter(({ isProtected }) => open || !isProtected),
          Option.map(({ bearer }) => bearer)
        );
      }).pipe(
        Effect.orElseSucceed(() => Option.none<StoredBearer>()),
        Effect.withSpan("BearerCustody.usable")
      ),
      gate: serial(
        Effect.gen(function* () {
          const session = yield* storage.read;

          if (Option.isNone(session)) return "Missing" as const;

          if (!session.value.isProtected) return "Off" as const;

          return (yield* gate.isOpen) ? ("Open" as const) : ("Closed" as const);
        })
      ).pipe(Effect.withSpan("BearerCustody.gate")),
      keep: (bearer) =>
        gate.close.pipe(
          Effect.andThen(storage.write({ bearer, isProtected: false })),
          serial,
          Effect.withSpan("BearerCustody.keep")
        ),
      discard: storage.remove.pipe(
        Effect.andThen(gate.close),
        serial,
        Effect.withSpan("BearerCustody.discard")
      ),
      setProtection: (isProtected) =>
        gate.open.pipe(
          Effect.andThen(serial(writeProtection(storage, isProtected))),
          Effect.withSpan("BearerCustody.setProtection")
        ),
      openGate: gate.open,
      closeGate: gate.close,
      closeGateWhenAwayTooLong: gate.closeWhenAwayTooLong,
      startAbsence: gate.startAbsence,
      endAbsence: gate.endAbsence,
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
