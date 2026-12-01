import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Clock, Data, Effect, Schema } from "effect";
import { DisclosureSnapshot } from "../../../src/core/consent/contract";
import type { UserId } from "../../../src/core/identity/contract";
import { Notice } from "../../../src/core/notices/contract";
import { startTrialPeriod } from "../../../src/core/onboarding/operations";
import { withStoreCapacity } from "../../runtime/sqlite/operations";
import { stageNotice } from "../../whatsapp/operations";
import type { SignupReservation } from "../contract";
import { SignupDisclosure } from "./disclosure";

export class EnrolmentRefused extends Data.TaggedError("EnrolmentRefused") {}

const requireWrite = (rows: ReadonlyArray<unknown>): Effect.Effect<void, EnrolmentRefused> =>
  rows.length === 1 ? Effect.void : Effect.fail(new EnrolmentRefused());

export const enrolWebUser = Effect.fn(function* (user: UserId, now: number) {
  const sql = yield* SqliteClient;
  const trial = startTrialPeriod(now);

  return yield* sql`INSERT INTO users(id,service_market,locale,time_zone,created_at_ms,trial_started_at_ms,trial_ends_at_ms,lifetime_registered) VALUES(${user},'CO','es-CO','America/Bogota',${now},${trial.startsAt},${trial.endsAt},1) RETURNING 1`;
});

export const isCurrentSignup = Effect.fn(function* (reservation: typeof SignupReservation.Type) {
  const disclosure = yield* Schema.decodeEffect(Schema.fromJsonString(DisclosureSnapshot))(
    reservation.consent.disclosure
  );

  return disclosure.revision === (yield* SignupDisclosure).revision;
});

const createUser = Effect.fn(function* (
  reservation: typeof SignupReservation.Type,
  storage: DurableObjectStorage
) {
  const sql = yield* SqliteClient;
  const { user, caller, consent } = reservation;

  const [existing] =
    yield* sql`SELECT 1 FROM users u JOIN consent_history c ON c.user_id=u.id AND c.id=${consent.exchange} WHERE u.id=${user} AND u.whatsapp_portfolio_id=${caller.portfolio} AND u.whatsapp_bsuid=${caller.bsuid}`;

  if (existing !== undefined) return "created" as const;

  const [occupied] = yield* sql`SELECT 1 FROM users UNION ALL SELECT 1 FROM erasure_requests`;

  if (occupied !== undefined) return "refused" as const;
  const now = yield* Clock.currentTimeMillis;
  const trial = startTrialPeriod(now);
  yield* requireWrite(
    yield* sql`INSERT INTO users(id,service_market,locale,time_zone,created_at_ms,trial_started_at_ms,trial_ends_at_ms,whatsapp_portfolio_id,whatsapp_bsuid,whatsapp_endpoint,whatsapp_verified_at_ms,lifetime_registered) VALUES(${user},'CO','es-CO','America/Bogota',${now},${trial.startsAt},${trial.endsAt},${caller.portfolio},${caller.bsuid},${caller.endpoint},${consent.receivedAt},1) RETURNING 1`
  );
  yield* requireWrite(
    yield* sql`INSERT INTO consent_history(id,user_id,record_type,occurred_at_ms,disclosure_json,disclosure_message_id,decision_message_id,decision_received_at_ms) VALUES(${consent.exchange},${user},'processing_grant',${consent.decidedAt},${consent.disclosure},${consent.disclosureMessage},${consent.decisionMessage},${consent.receivedAt}) RETURNING 1`
  );
  yield* stageNotice(user, Notice.cases.Welcome.make({}), storage);
  yield* stageNotice(
    user,
    Notice.cases.ProviderLinkReminder.make({ trialEndsAt: trial.endsAt }),
    storage
  );

  return "created" as const;
});

export const enrolWhatsAppUser = Effect.fn(function* (
  reservation: typeof SignupReservation.Type,
  storage: DurableObjectStorage
) {
  const sql = yield* SqliteClient;

  return yield* sql
    .withTransaction(createUser(reservation, storage))
    .pipe(withStoreCapacity("growth"));
});
