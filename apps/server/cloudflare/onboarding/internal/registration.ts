import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Clock, DateTime, Effect, Option, Schema } from "effect";
import { DisclosureSnapshot } from "../../../src/core/consent/contract";
import type { UserId } from "../../../src/core/identity/contract";
import { Notice } from "../../../src/core/notices/contract";
import {
  recordWhatsAppGrant,
  recordedWhatsAppGrantQuery,
  whatsappSignupDisclosure,
} from "../../../src/shell/consent/operations";
import { registerUser } from "../../identity/operations";
import { withStoreCapacity } from "../../runtime/sqlite/operations";
import { stageNotice } from "../../whatsapp/operations";
import { RegistrationRefused, type SignupReservation } from "../contract";

const requireWrite = (written: boolean): Effect.Effect<void, RegistrationRefused> =>
  written ? Effect.void : Effect.fail(new RegistrationRefused());

export const registerWebUser = Effect.fn(function* (user: UserId, now: number) {
  const registered = yield* registerUser({ user, now, whatsapp: Option.none() });

  return Option.isSome(registered) ? ("created" as const) : ("refused" as const);
});

export const isCurrentSignup = Effect.fn(function* (reservation: typeof SignupReservation.Type) {
  const disclosure = yield* Schema.decodeEffect(Schema.fromJsonString(DisclosureSnapshot))(
    reservation.consent.disclosure
  );

  return disclosure.revision === whatsappSignupDisclosure().revision;
});

export const isSignupRecorded = Effect.fn(function* (reservation: typeof SignupReservation.Type) {
  const sql = yield* SqliteClient;
  const { user, caller, consent } = reservation;

  const [existing] =
    yield* sql`SELECT 1 FROM users WHERE id=${user} AND whatsapp_portfolio_id=${caller.portfolio} AND whatsapp_bsuid=${caller.bsuid}`;

  if (existing === undefined) return false;
  const granted = recordedWhatsAppGrantQuery({ exchange: consent.exchange, user });

  return (yield* sql.unsafe(granted.sql, granted.params)).length === 1;
});

const createUser = Effect.fn(function* (
  reservation: typeof SignupReservation.Type,
  storage: DurableObjectStorage
) {
  const sql = yield* SqliteClient;
  const { user, caller, consent } = reservation;

  if (yield* isSignupRecorded(reservation)) return "created" as const;

  const [occupied] = yield* sql`SELECT 1 FROM users UNION ALL SELECT 1 FROM erasure_requests`;

  if (occupied !== undefined) return "refused" as const;
  const now = yield* Clock.currentTimeMillis;

  const registered = yield* registerUser({
    user,
    now,
    whatsapp: Option.some({ ...caller, verifiedAt: consent.receivedAt }),
  });

  if (Option.isNone(registered)) return yield* new RegistrationRefused();

  const grant = recordWhatsAppGrant({ ...consent, record: "processing_grant", user });

  yield* requireWrite((yield* sql.unsafe(grant.sql, grant.params)).length === 1);
  yield* stageNotice(user, Notice.cases.Welcome.make({}), storage);
  yield* stageNotice(
    user,
    Notice.cases.ProviderLinkReminder.make({
      trialEndsAt: DateTime.toEpochMillis(registered.value.endsAt),
    }),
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
