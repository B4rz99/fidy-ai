import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Effect } from "effect";
import type { UserId } from "../../../src/core/identity/contract";
import type { OwnedStatement } from "../../../src/shell/owner-write/contract";
import { trialPeriodUnpaidCondition } from "../../../src/shell/subscription/operations";
import { liveOAuthConnectionExistsCondition } from "../../oauth-agents/contract";
import { providerCredentialExistsCondition } from "../../provider-authentication/contract";

const column = (sql: string): OwnedStatement => ({ sql, params: [] });

export const noticeWantedCondition = ({
  user,
  now,
}: Readonly<{
  user: UserId;
  now: number;
}>): OwnedStatement => {
  const userExpression = (): OwnedStatement => ({ sql: "?", params: [user] });
  const trialEndsAt = column("n.dependency_trial_ends_ms");

  const trial = trialPeriodUnpaidCondition({
    user: userExpression(),
    trialEndsAt,
    nowEpochMs: now,
  });

  const credential = providerCredentialExistsCondition(userExpression());

  const linkTrial = trialPeriodUnpaidCondition({
    user: userExpression(),
    trialEndsAt,
    nowEpochMs: now,
  });

  const oauth = liveOAuthConnectionExistsCondition({
    user: userExpression(),
    id: column("n.dependency_connection_id"),
    expiresAt: column("n.dependency_expires_ms"),
    now,
  });

  return {
    sql: `(n.dependency_kind='Independent' OR (n.dependency_kind='TrialPeriod' AND ${trial.sql}) OR (n.dependency_kind='ProviderLink' AND NOT ${credential.sql} AND ${linkTrial.sql}) OR (n.dependency_kind='OAuthConnection' AND ${oauth.sql}))`,
    params: [...trial.params, ...credential.params, ...linkTrial.params, ...oauth.params],
  };
};

export const noticeStillWanted = Effect.fn(function* (user: UserId, notice: string, now: number) {
  const sql = yield* SqliteClient;
  const wanted = noticeWantedCondition({ user, now });

  return (
    (yield* sql.unsafe(`SELECT 1 FROM notices n WHERE n.user_id=? AND n.id=? AND ${wanted.sql}`, [
      user,
      notice,
      ...wanted.params,
    ])).length === 1
  );
});
