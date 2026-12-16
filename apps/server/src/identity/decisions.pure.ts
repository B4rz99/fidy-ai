import { DateTime, Effect, Schema } from "effect";
import { IanaTimeZone, Locale, ServiceMarket } from "~/kernel/context.pure";
import { TrialPeriod, User, type UserId } from "./model.pure";

export const trialPeriodStartingAt = (createdAt: DateTime.Utc): TrialPeriod =>
  Schema.decodeSync(TrialPeriod)({
    startedAt: DateTime.formatIso(createdAt),
    endsAt: createdAt.pipe(DateTime.addDuration("168 hours"), DateTime.formatIso),
  });

export const isTrialPeriodActive = Effect.fn("isTrialPeriodActive")(function* (
  trialPeriod: TrialPeriod,
  now: DateTime.Utc
) {
  return yield* Effect.succeed(
    DateTime.Order(trialPeriod.startedAt, now) <= 0 && DateTime.Order(now, trialPeriod.endsAt) < 0
  );
});

export const makeColombianUser = ({
  userId,
  createdAt,
}: Readonly<{ userId: UserId }> & Pick<User, "createdAt">): User =>
  User.make({
    id: userId,
    serviceMarket: ServiceMarket.make("CO"),
    locale: Locale.make("es-CO"),
    timeZone: IanaTimeZone.make("America/Bogota"),
    trialPeriod: trialPeriodStartingAt(createdAt),
    createdAt,
  });
