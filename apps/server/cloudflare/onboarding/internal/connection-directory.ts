import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { type Cause, Clock, Effect, Schema } from "effect";
import { ConnectCodeRegistration, ConnectionReservation, ConnectionSettlement } from "../contract";

const noContent = (): Response => new Response(null, { status: 204 });

const refused = (): Response => new Response(null, { status: 409 });

const requestText = (request: Request): Effect.Effect<string, Cause.UnknownError> =>
  Effect.tryPromise(() => request.text());

export const registerConnectCode = Effect.fn(function* (request: Request) {
  const code = yield* Schema.decodeEffect(Schema.fromJsonString(ConnectCodeRegistration))(
    yield* requestText(request)
  );

  const sql = yield* SqliteClient;

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const routed = yield* sql`SELECT 1 FROM whatsapp_routes WHERE user_id=${code.user}`;

      if (routed.length !== 0) return refused();
      yield* sql`DELETE FROM whatsapp_consent_exchanges WHERE connect_user=${code.user} AND NOT EXISTS(SELECT 1 FROM whatsapp_routes w WHERE w.attempt_id=whatsapp_consent_exchanges.id)`;
      yield* sql`DELETE FROM whatsapp_connect_codes WHERE user_id=${code.user}`;
      yield* sql`INSERT INTO whatsapp_connect_codes(digest,user_id,expires_at_ms) VALUES(${code.code},${code.user},${code.expiresAt})`;

      return noContent();
    })
  );
});

export const reserveConnection = Effect.fn(function* (request: Request) {
  const reservation = yield* Schema.decodeEffect(Schema.fromJsonString(ConnectionReservation))(
    yield* requestText(request)
  );

  const sql = yield* SqliteClient;
  const now = yield* Clock.currentTimeMillis;
  const { portfolio, bsuid } = reservation.caller;

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const reserved =
        yield* sql`INSERT INTO whatsapp_routes(portfolio,bsuid,user_id,attempt_id) SELECT ${portfolio},${bsuid},${reservation.user},${reservation.exchange} WHERE EXISTS(SELECT 1 FROM whatsapp_consent_exchanges WHERE id=${reservation.exchange} AND connect_user=${reservation.user} AND decision='accepted' AND portfolio=${portfolio} AND bsuid=${bsuid} AND expires_at_ms>${now}) AND NOT EXISTS(SELECT 1 FROM whatsapp_routes WHERE user_id=${reservation.user}) ON CONFLICT DO NOTHING RETURNING 1`;

      return reserved.length === 1 ? noContent() : refused();
    })
  );
});

export const settleConnection = Effect.fn(function* (request: Request) {
  const settlement = yield* Schema.decodeEffect(Schema.fromJsonString(ConnectionSettlement))(
    yield* requestText(request)
  );

  const sql = yield* SqliteClient;
  const { user, exchange } = settlement;

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`DELETE FROM whatsapp_connect_codes WHERE user_id=${user}`;

      if (settlement.decision === "cancelled") {
        yield* sql`DELETE FROM whatsapp_routes WHERE user_id=${user} AND attempt_id=${exchange} AND established=0`;
        yield* sql`DELETE FROM whatsapp_consent_exchanges WHERE id=${exchange} AND connect_user=${user}`;

        return noContent();
      }

      yield* sql`UPDATE whatsapp_routes SET established=1 WHERE user_id=${user} AND attempt_id=${exchange} AND established=0`;

      const established =
        yield* sql`SELECT 1 FROM whatsapp_routes WHERE user_id=${user} AND attempt_id=${exchange} AND established=1`;

      return established.length === 1 ? noContent() : refused();
    })
  );
});

const pageSize = 32;

export const drainCallerExpiry = Effect.fn(function* (now: number) {
  const sql = yield* SqliteClient;
  yield* sql`DELETE FROM whatsapp_consent_exchanges WHERE id IN(SELECT e.id FROM whatsapp_consent_exchanges e WHERE e.expires_at_ms<=${now} AND NOT EXISTS(SELECT 1 FROM whatsapp_routes w WHERE w.attempt_id=e.id AND w.established=0) ORDER BY e.expires_at_ms LIMIT ${pageSize})`;
  yield* sql`DELETE FROM whatsapp_consent_sends WHERE inbound IN(SELECT inbound FROM whatsapp_consent_sends WHERE expires_at_ms<=${now} ORDER BY expires_at_ms LIMIT ${pageSize})`;
  yield* sql`DELETE FROM whatsapp_connect_codes WHERE digest IN(SELECT digest FROM whatsapp_connect_codes WHERE expires_at_ms<=${now} ORDER BY expires_at_ms LIMIT ${pageSize})`;
});

export const forgetCallers = Effect.fn(function* (user: string) {
  const sql = yield* SqliteClient;

  const sends =
    yield* sql`DELETE FROM whatsapp_consent_sends WHERE inbound IN(SELECT s.inbound FROM whatsapp_consent_sends s JOIN whatsapp_routes w ON w.portfolio=s.portfolio AND w.bsuid=s.bsuid WHERE w.user_id=${user} LIMIT ${pageSize}) RETURNING 1`;

  const exchanges =
    yield* sql`DELETE FROM whatsapp_consent_exchanges WHERE id IN(SELECT id FROM whatsapp_consent_exchanges WHERE user_id=${user} OR connect_user=${user} LIMIT ${pageSize}) RETURNING 1`;

  const codes = yield* sql`DELETE FROM whatsapp_connect_codes WHERE user_id=${user} RETURNING 1`;

  return sends.length < pageSize && exchanges.length < pageSize && codes.length < pageSize;
});
