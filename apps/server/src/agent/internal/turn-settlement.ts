import { Deferred, Effect, Option, Semaphore } from "effect";

const maximumHeldReads = 4;

const heldReadMs = 25_000;

type TurnRead = Readonly<{ reply: Response; settled: boolean }>;

export type TurnSettlement = Readonly<{
  announce: Effect.Effect<void>;
  hold: <Failure, Requirements>(
    read: Effect.Effect<TurnRead, Failure, Requirements>
  ) => Effect.Effect<Response, Failure, Requirements>;
}>;

export const settledRead = (reply: Response): TurnRead => ({ reply, settled: true });

export const makeTurnSettlement = (): TurnSettlement => {
  const heldReads = Semaphore.makeUnsafe(maximumHeldReads);
  let upcoming = Deferred.makeUnsafe<void>();

  return {
    announce: Effect.suspend(() => {
      const settled = upcoming;
      upcoming = Deferred.makeUnsafe<void>();

      return Deferred.succeed(settled, undefined).pipe(Effect.asVoid);
    }),
    hold: (read) =>
      Effect.gen(function* () {
        const settlement = upcoming;
        const observed = yield* read;

        if (observed.settled) return observed.reply;

        const held = yield* Deferred.await(settlement).pipe(
          Effect.timeoutOption(heldReadMs),
          heldReads.withPermitsIfAvailable(1)
        );

        return Option.isNone(held) ? observed.reply : (yield* read).reply;
      }),
  };
};
