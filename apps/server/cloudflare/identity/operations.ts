import type { ReservedIdentity } from "../directory/contract";
import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import type { LocalMutationPlan, LocalMutationResult } from "../canonical-admission/contract";
import { prepareLocalWrite } from "../canonical-admission/operations";
import { prepareCurrentUser } from "../../src/shell/identity/operations";
import { IdentityUnavailable } from "./contract";
import { DateTime, Effect, Option, Schema } from "effect";
import {
  User,
  type UserId,
  type UserPreferences,
  type WhatsAppBusinessPhoneNumberId,
  type WhatsAppBusinessPortfolioId,
  type WhatsAppBusinessScopedUserId,
} from "../../src/core/identity/contract";
import { trialPeriodStartingAt } from "../../src/core/identity/operations";
import { Notice } from "../../src/core/notices/contract";
import { stageNotice } from "../notices/operations";

export const readLocalProfile = Effect.fn(function* (user: UserId) {
  const sql = yield* SqliteClient;
  const read = yield* prepareCurrentUser(user);
  const result = yield* read.decode(yield* sql.unsafe(read.statement.sql, read.statement.params));

  return {
    status: 200,
    outcome: "success" as const,
    body: { data: yield* Schema.encodeEffect(User)(result.data), next: [] },
  } satisfies LocalMutationResult;
});

export const prepareLocalPreferences = ({
  user,
  preferences,
}: Readonly<{ user: UserId; preferences: UserPreferences }>): LocalMutationPlan =>
  prepareLocalWrite({
    targets: ["identity.preferences"],
    commit: Effect.gen(function* () {
      const sql = yield* SqliteClient;

      const changed =
        yield* sql`UPDATE users SET locale=${preferences.locale},time_zone=${preferences.timeZone} WHERE id=${user} RETURNING id`;

      if (changed.length !== 1) return yield* new IdentityUnavailable();

      return yield* readLocalProfile(user);
    }),
  });

export const activateWhatsAppIdentity = Effect.fn(function* (change: typeof ReservedIdentity.Type) {
  const sql = yield* SqliteClient;

  const rows =
    yield* sql`UPDATE users SET whatsapp_bsuid=${change.next_key},whatsapp_revision=whatsapp_revision+1,whatsapp_verified_at_ms=${change.occurred_at_ms} WHERE id=${change.user_id} AND whatsapp_portfolio_id=${change.scope} AND whatsapp_bsuid=${change.prior_key} AND whatsapp_verified_at_ms<${change.occurred_at_ms} AND whatsapp_revision=${change.revision} AND lifetime_registered=1 AND NOT EXISTS(SELECT 1 FROM erasure_requests) RETURNING 1`;

  return rows.length === 1;
});

type WhatsAppRegistration = Readonly<{
  portfolio: WhatsAppBusinessPortfolioId;
  bsuid: WhatsAppBusinessScopedUserId;
  endpoint: WhatsAppBusinessPhoneNumberId;
  verifiedAt: number;
}>;

export const registerUser = Effect.fn(function* (
  registration: Readonly<{
    user: UserId;
    now: number;
    whatsapp: Option.Option<WhatsAppRegistration>;
  }>
) {
  const sql = yield* SqliteClient;
  const { user, now } = registration;
  const trial = trialPeriodStartingAt(DateTime.makeUnsafe(now));

  const whatsapp = Option.match(registration.whatsapp, {
    onNone: () => ({ portfolio: null, bsuid: null, endpoint: null, verifiedAt: null }),
    onSome: (identity) => identity,
  });

  const created = yield* sql.withTransaction(
    Effect.gen(function* () {
      const inserted =
        yield* sql`INSERT INTO users(id,service_market,locale,time_zone,created_at_ms,trial_started_at_ms,trial_ends_at_ms,whatsapp_portfolio_id,whatsapp_bsuid,whatsapp_endpoint,whatsapp_verified_at_ms,lifetime_registered) VALUES(${user},'CO','es-CO','America/Bogota',${now},${DateTime.toEpochMillis(trial.startedAt)},${DateTime.toEpochMillis(trial.endsAt)},${whatsapp.portfolio},${whatsapp.bsuid},${whatsapp.endpoint},${whatsapp.verifiedAt},1) ON CONFLICT DO NOTHING RETURNING 1`;

      if (inserted.length !== 1) return false;

      yield* stageNotice(
        user,
        Notice.cases.TrialPeriodEnding.make({ trialEndsAt: DateTime.toEpochMillis(trial.endsAt) })
      );

      return true;
    })
  );

  return created ? Option.some(trial) : Option.none();
});

export const attachWhatsAppIdentity = Effect.fn(function* (
  user: UserId,
  identity: WhatsAppRegistration
) {
  const sql = yield* SqliteClient;

  const attached =
    yield* sql`UPDATE users SET whatsapp_portfolio_id=${identity.portfolio},whatsapp_bsuid=${identity.bsuid},whatsapp_endpoint=${identity.endpoint},whatsapp_verified_at_ms=${identity.verifiedAt} WHERE id=${user} AND whatsapp_bsuid IS NULL AND NOT EXISTS(SELECT 1 FROM erasure_requests) RETURNING 1`;

  return attached.length === 1;
});

export const detachWhatsAppIdentity = Effect.fn(function* (user: UserId) {
  const sql = yield* SqliteClient;

  const detached =
    yield* sql`UPDATE users SET whatsapp_portfolio_id=NULL,whatsapp_bsuid=NULL,whatsapp_endpoint=NULL,whatsapp_verified_at_ms=NULL WHERE id=${user} AND whatsapp_bsuid IS NOT NULL AND NOT EXISTS(SELECT 1 FROM erasure_requests) RETURNING 1`;

  return detached.length === 1;
});
