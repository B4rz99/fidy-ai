import { Clock, Context, DateTime, Duration, Effect, Layer, Option, Ref, Semaphore } from "effect";
import { BearerSource } from "@/transport/http";
import { SessionFailure } from "./contract";
import { SecureStorage, type StoredBearer } from "./secure-storage";

export type Gate = Readonly<{ isProtected: boolean; isLocked: boolean }>;

type Moment = Readonly<{ wall: DateTime.Utc; awake: bigint }>;

type GateState = Readonly<{
  isProtected: boolean;
  passed: boolean;
  leftAt: Option.Option<Moment>;
}>;

const lockingAbsence = Duration.fromInputUnsafe("5 minutes");

const isLongEnough = Duration.isGreaterThanOrEqualTo(lockingAbsence);

const currentMoment: Effect.Effect<Moment> = Effect.all({
  wall: DateTime.now,
  awake: Clock.monotonicTimeNanos,
});

const isTooLongAgo = (leftAt: Option.Option<Moment>, now: Moment): boolean =>
  Option.exists(
    leftAt,
    ({ wall, awake }) =>
      DateTime.isLessThan(now.wall, wall) ||
      wall.pipe(DateTime.distance(now.wall), isLongEnough) ||
      isLongEnough(Duration.nanos(now.awake - awake))
  );

const makeGate = Effect.gen(function* () {
  const state = yield* Ref.make<GateState>({
    isProtected: false,
    passed: false,
    leftAt: Option.none(),
  });

  const change = (next: (current: GateState, now: Moment) => GateState): Effect.Effect<void> =>
    Effect.flatMap(currentMoment, (now) => Ref.update(state, (current) => next(current, now)));

  const isPassed = Effect.gen(function* () {
    const now = yield* currentMoment;
    const { passed, leftAt } = yield* Ref.get(state);

    return passed && !isTooLongAgo(leftAt, now);
  });

  return {
    isPassed,
    current: Effect.gen(function* () {
      const { isProtected } = yield* Ref.get(state);

      return { isProtected, isLocked: isProtected && !(yield* isPassed) };
    }),
    protect: (isProtected: boolean): Effect.Effect<void> =>
      change((current) => ({ ...current, isProtected })),
    reset: change(({ leftAt }) => ({ isProtected: false, passed: false, leftAt })),
    pass: change(({ isProtected, leftAt }, now) => ({
      isProtected,
      passed: true,
      leftAt: Option.map(leftAt, () => now),
    })),
    close: change((current) => ({ ...current, passed: false })),
    leave: change((current, now) => ({
      ...current,
      leftAt: Option.orElseSome(current.leftAt, () => now),
    })),
    comeBack: Effect.gen(function* () {
      const now = yield* currentMoment;

      return yield* Ref.modify(state, ({ isProtected, passed, leftAt }) => {
        const tooLong = isTooLongAgo(leftAt, now);

        return [tooLong, { isProtected, passed: passed && !tooLong, leftAt: Option.none() }];
      });
    }),
  };
});

const nothingToProtect = Effect.logWarning("There was no stored session to protect").pipe(
  Effect.andThen(Effect.fail(SessionFailure.make({ reason: "SignedOut" })))
);

export class BearerCustody extends Context.Service<
  BearerCustody,
  {
    readonly storedIgnoringGate: Effect.Effect<Option.Option<StoredBearer>, SessionFailure>;
    readonly usable: Effect.Effect<Option.Option<StoredBearer>>;
    readonly gate: Effect.Effect<Gate>;
    readonly keep: (bearer: StoredBearer) => Effect.Effect<void, SessionFailure>;
    readonly discard: Effect.Effect<void>;
    readonly refreshProtection: Effect.Effect<void, SessionFailure>;
    readonly pass: Effect.Effect<boolean, SessionFailure>;
    readonly setProtection: (isProtected: boolean) => Effect.Effect<void, SessionFailure>;
    readonly leave: Effect.Effect<void>;
    readonly comeBack: Effect.Effect<boolean>;
  }
>()("@fidy/mobile/session/custody/BearerCustody") {
  static readonly make = Effect.gen(function* () {
    const storage = yield* SecureStorage;
    const gate = yield* makeGate;
    const serial = (yield* Semaphore.make(1)).withPermit;

    const rememberProtection = Effect.gen(function* () {
      const session = yield* storage.read;

      if (Option.isSome(session)) yield* gate.protect(session.value.isProtected);

      return Option.isSome(session);
    }).pipe(serial);

    const writeProtection = Effect.fnUntraced(function* (isProtected: boolean) {
      const session = yield* storage.read;

      if (Option.isNone(session)) return yield* nothingToProtect;

      yield* storage.write({ bearer: session.value.bearer, isProtected });
      yield* gate.protect(isProtected);
    }, serial);

    return BearerCustody.of({
      storedIgnoringGate: storage.read.pipe(
        Effect.map(Option.map(({ bearer }) => bearer)),
        Effect.withSpan("BearerCustody.storedIgnoringGate")
      ),
      usable: Effect.gen(function* () {
        const session = yield* storage.read;
        const isPassed = yield* gate.isPassed;

        return session.pipe(
          Option.filter(({ isProtected }) => isPassed || !isProtected),
          Option.map(({ bearer }) => bearer)
        );
      }).pipe(
        Effect.orElseSucceed(() => Option.none<StoredBearer>()),
        Effect.withSpan("BearerCustody.usable")
      ),
      gate: gate.current.pipe(Effect.withSpan("BearerCustody.gate")),
      keep: (bearer) =>
        storage
          .write({ bearer, isProtected: false })
          .pipe(Effect.andThen(gate.reset), serial, Effect.withSpan("BearerCustody.keep")),
      discard: storage.remove.pipe(
        Effect.andThen(gate.reset),
        serial,
        Effect.withSpan("BearerCustody.discard")
      ),
      refreshProtection: Effect.asVoid(rememberProtection).pipe(
        Effect.withSpan("BearerCustody.refreshProtection")
      ),
      pass: gate.pass.pipe(
        Effect.andThen(rememberProtection),
        Effect.tapError(() => gate.close),
        Effect.withSpan("BearerCustody.pass")
      ),
      setProtection: (isProtected) =>
        gate.pass.pipe(
          Effect.andThen(writeProtection(isProtected)),
          Effect.withSpan("BearerCustody.setProtection")
        ),
      leave: gate.leave.pipe(Effect.withSpan("BearerCustody.leave")),
      comeBack: gate.comeBack.pipe(Effect.withSpan("BearerCustody.comeBack")),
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
