import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Effect } from "effect";
import type { UserId } from "../../../src/core/identity/contract";
import { activePaidSubscriptionCondition } from "../../../src/shell/subscription/operations";

export const isProviderLinkReminderWanted = Effect.fn(function* (
  user: UserId,
  trialEndsAt: number,
  now: number
) {
  const sql = yield* SqliteClient;
  const paying = activePaidSubscriptionCondition({ userId: user, nowEpochMs: now });

  const wanted = yield* sql.unsafe(
    "SELECT 1 FROM users u WHERE u.id=? AND u.trial_ends_at_ms=? AND u.trial_ends_at_ms>? AND NOT EXISTS(SELECT 1 FROM provider_credentials c WHERE c.user_id=u.id) AND NOT " +
      paying.sql,
    [user, trialEndsAt, now, ...paying.params]
  );

  return wanted.length === 1;
});
