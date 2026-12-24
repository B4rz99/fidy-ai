import { Clock, type DateTime, Duration, Effect, Queue } from "effect";
import { TestClock } from "effect/testing";
import { requestDeadline } from "@/transport/http";

export const makePollClock = Effect.gen(function* () {
  const clock = yield* TestClock.make();
  const polls = yield* Queue.unbounded<Duration.Duration>();

  yield* clock.setTime(yield* Clock.currentTimeMillis);

  let loginLimited = false;

  const observed: Clock.Clock = {
    ...clock,
    sleep: (duration) =>
      Effect.suspend(() => {
        if (Duration.equals(duration, Duration.fromInputUnsafe(requestDeadline))) {
          return clock.sleep(duration);
        }

        if (!loginLimited) {
          loginLimited = true;

          return clock.sleep(duration);
        }

        return Effect.andThen(Queue.offer(polls, duration), clock.sleep(duration));
      }),
  };

  return {
    clock: observed,
    waitingToPoll: Queue.take(polls),
    pendingWaits: Effect.sync(() => clock.stateUnsafe().sleeps.length),
    nextPoll: Effect.tap(Queue.take(polls), (delay) => clock.adjust(delay)),
    advance: (duration: Duration.Input): Effect.Effect<void> => clock.adjust(duration),
    moveTo: (instant: DateTime.Utc): Effect.Effect<void> =>
      clock.setTime(instant.epochMilliseconds),
  };
});
