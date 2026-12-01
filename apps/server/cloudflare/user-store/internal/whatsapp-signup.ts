import { Clock, Data, Effect, Schema } from "effect";
import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { DisclosureSnapshot } from "../../../src/core/consent/contract";
import { whatsappSignupDisclosure } from "../../../src/shell/consent/operations";
import { WhatsAppSignupReservation } from "../../directory/contract";
import { withStoreCapacity } from "../../runtime/sqlite/operations";
import { registerUserLifetime } from "./registration";

const trialLengthMs = 604800000;

const created = (): Response =>
  Response.json({ status: "created" }, { headers: { "cache-control": "no-store" } });

const refused = (): Response => new Response(null, { status: 409 });

class WhatsAppSignupWriteRefused extends Data.TaggedError("WhatsAppSignupWriteRefused") {}

const requireWrite = (
  rows: ReadonlyArray<unknown>
): Effect.Effect<void, WhatsAppSignupWriteRefused> =>
  rows.length === 1 ? Effect.void : Effect.fail(new WhatsAppSignupWriteRefused());

type Reservation = typeof WhatsAppSignupReservation.Type;

const createUser = Effect.fn(function* (reservation: Reservation) {
  const sql = yield* SqliteClient;

  const [existing] =
    yield* sql`SELECT 1 FROM users u JOIN consent_history c ON c.user_id=u.id AND c.id=${reservation.exchange} WHERE u.id=${reservation.userId} AND u.whatsapp_portfolio_id=${reservation.portfolio} AND u.whatsapp_bsuid=${reservation.bsuid}`;

  if (existing !== undefined) return created();

  const [occupied] = yield* sql`SELECT 1 FROM users UNION ALL SELECT 1 FROM erasure_requests`;

  if (occupied !== undefined) return refused();
  const now = yield* Clock.currentTimeMillis;
  yield* requireWrite(
    yield* sql`INSERT INTO users(id,service_market,locale,time_zone,created_at_ms,trial_started_at_ms,trial_ends_at_ms,whatsapp_portfolio_id,whatsapp_bsuid,whatsapp_endpoint,whatsapp_verified_at_ms,lifetime_registered) VALUES(${reservation.userId},'CO','es-CO','America/Bogota',${now},${now},${now + trialLengthMs},${reservation.portfolio},${reservation.bsuid},${reservation.endpoint},${reservation.receivedAt},1) RETURNING 1`
  );
  yield* requireWrite(
    yield* sql`INSERT INTO consent_history(id,user_id,record_type,occurred_at_ms,disclosure_json,disclosure_message_id,decision_message_id,decision_received_at_ms) VALUES(${reservation.exchange},${reservation.userId},'processing_grant',${reservation.decidedAt},${reservation.disclosure},${reservation.disclosureMessage},${reservation.decisionMessage},${reservation.receivedAt}) RETURNING 1`
  );

  return created();
});

export const createWhatsAppUser = Effect.fn(function* (
  request: Request,
  maintenance: Pick<DurableObjectNamespace, "getByName">,
  owns: (user: string) => boolean
) {
  const reservation = yield* Schema.decodeUnknownEffect(WhatsAppSignupReservation)(
    yield* Effect.tryPromise(() => request.json())
  );

  if (!owns(reservation.userId)) return refused();

  const disclosure = yield* Schema.decodeEffect(Schema.fromJsonString(DisclosureSnapshot))(
    reservation.disclosure
  );

  if (disclosure.revision !== whatsappSignupDisclosure().revision) return refused();
  yield* registerUserLifetime(maintenance, reservation.userId);

  return yield* createUser(reservation).pipe(withStoreCapacity("growth"));
});
