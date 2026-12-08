import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Effect, Match, Schema } from "effect";
import type { UserId } from "../../../src/core/identity/contract";
import type { NoticeFreshnessDependency } from "../../../src/core/notices/operations";
import type { OwnedStatement } from "../../../src/shell/owner-write/contract";
import { trialPeriodUnpaidQuery } from "../../../src/shell/subscription/operations";
import { liveOAuthConnectionCondition } from "../../oauth-agents/contract";
import { providerCredentialQuery } from "../../provider-authentication/contract";

const CredentialStanding = Schema.Tuple([Schema.Struct({ established: Schema.Literals([0, 1]) })]);

const holds = Effect.fn(function* (query: OwnedStatement) {
  const sql = yield* SqliteClient;

  return (yield* sql.unsafe(query.sql, query.params)).length === 1;
});

const linkReminderWanted = Effect.fn(function* (user: UserId, trialEndsAt: number, now: number) {
  const sql = yield* SqliteClient;
  const credential = providerCredentialQuery(user);

  const [standing] = yield* Schema.decodeUnknownEffect(CredentialStanding)(
    yield* sql.unsafe(credential.sql, credential.params)
  );

  if (standing.established === 1) return false;

  return yield* holds(trialPeriodUnpaidQuery({ userId: user, trialEndsAt, nowEpochMs: now }));
});

export const noticeStillWanted = Effect.fn(function* (
  user: UserId,
  dependency: NoticeFreshnessDependency,
  now: number
) {
  return yield* Match.value(dependency).pipe(
    Match.tagsExhaustive({
      Independent: () => Effect.succeed(true),
      ProviderLink: ({ trialEndsAt }) => linkReminderWanted(user, trialEndsAt, now),
      TrialPeriod: ({ trialEndsAt }) =>
        holds(trialPeriodUnpaidQuery({ userId: user, trialEndsAt, nowEpochMs: now })),
      OAuthConnection: ({ connectionId, expiresAt }) =>
        holds(liveOAuthConnectionCondition({ user, id: connectionId, expiresAt, now })),
    })
  );
});
