import { Effect, Predicate, Schedule } from "effect";

const limitedRetries = 3;

export const retryLimited = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.retry(effect, {
    while: Predicate.isTagged("ResourceLimited"),
    schedule: Schedule.spaced("1 second"),
    times: limitedRetries,
  });
