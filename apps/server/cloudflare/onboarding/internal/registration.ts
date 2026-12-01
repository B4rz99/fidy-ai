import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Clock, Data, Effect, Option, Schema } from "effect";
import { DisclosureSnapshot } from "../../../src/core/consent/contract";
import type { UserId } from "../../../src/core/identity/contract";
import { Notice } from "../../../src/core/notices/contract";
import { startTrialPeriod } from "../../../src/core/onboarding/operations";
import {
  recordWhatsAppGrant,
  whatsappSignupDisclosure,
} from "../../../src/shell/consent/operations";
import { registerUser } from "../../identity/operations";
import { withStoreCapacity } from "../../runtime/sqlite/operations";
import { stageNotice } from "../../whatsapp/operations";
import type { SignupReservation } from "../contract";

export class RegistrationRefused extends Data.TaggedError("RegistrationRefused") {}

const requireWrite = (written: boolean): Effect.Effect<void, RegistrationRefused> =>
  written ? Effect.void : Effect.fail(new RegistrationRefused());

export const registerWebUser = Effect.fn(function* (user: UserId, now: number) {
  const registered = yield* registerUser({
    user,
    now,
    trial: startTrialPeriod(now),
    whatsapp: Option.none(),
  });

  return registered ? ("created" as const) : ("refused" as const);
});

export const isCurrentSignup = Effect.fn(function* (reservation: typeof SignupReservation.Type) {
  const disclosure = yield* Schema.decodeEffect(Schema.fromJsonString(DisclosureSnapshot))(
    reservation.consent.disclosure
  );

  return disclosure.revision === whatsappSignupDisclosure().revision;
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
    yield* registerUser({
      user,
      now,
      trial,
      whatsapp: Option.some({ ...caller, verifiedAt: consent.receivedAt }),
    })
  );

  const grant = recordWhatsAppGrant({ ...consent, record: "processing_grant", user });

  yield* requireWrite((yield* sql.unsafe(grant.sql, grant.params)).length === 1);
  yield* stageNotice(user, Notice.cases.Welcome.make({}), storage);
  yield* stageNotice(
    user,
    Notice.cases.ProviderLinkReminder.make({ trialEndsAt: trial.endsAt }),
    storage
  );

  return "created" as const;
});

export const registerWhatsAppUser = Effect.fn(function* (
  reservation: typeof SignupReservation.Type,
  storage: DurableObjectStorage
) {
  const sql = yield* SqliteClient;

  return yield* sql
    .withTransaction(createUser(reservation, storage))
    .pipe(withStoreCapacity("growth"));
});
