import { Data } from "effect";
import type { UserId } from "../../src/core/identity/contract";
import type { OwnedStatement } from "../../src/shell/owner-write/contract";
import { activePaidSubscriptionCondition } from "../../src/shell/subscription/operations";

export class IdentityUnavailable extends Data.TaggedError("IdentityUnavailable")<{}> {}

export const trialPeriodUnpaidQuery = ({
  user,
  trialEndsAt,
  now,
}: Readonly<{ user: UserId; trialEndsAt: number; now: number }>): OwnedStatement => {
  const paying = activePaidSubscriptionCondition({ userId: user, nowEpochMs: now });

  return {
    sql: `SELECT 1 FROM users u WHERE u.id=? AND u.trial_ends_at_ms=? AND u.trial_ends_at_ms>? AND NOT ${paying.sql}`,
    params: [user, trialEndsAt, now, ...paying.params],
  };
};
