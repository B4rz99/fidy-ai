import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { type Cause, Clock, Effect, Option, Schema } from "effect";
import type { UserId } from "../../../src/core/identity/contract";
import { callersRoutedTo, committedPendingAttempt, routedAttempt } from "../../directory/contract";
import {
  establishWhatsAppRoute,
  findWhatsAppRoute,
  findWhatsAppRouteForAttempt,
  holdsWhatsAppRoute,
  releaseStaleWhatsAppRoute,
  releaseUnestablishedWhatsAppRoute,
  releaseWhatsAppRoute,
  reserveWhatsAppRoute,
} from "../../directory/operations";
import { ConnectCodeRegistration, ConnectionReservation, ConnectionSettlement } from "../contract";

const noContent = (): Response => new Response(null, { status: 204 });

const refused = (): Response => new Response(null, { status: 409 });

const missing = (): Response => new Response(null, { status: 404 });

const requestText = (request: Request): Effect.Effect<string, Cause.UnknownError> =>
  Effect.tryPromise(() => request.text());

export const registerConnectCode = Effect.fn(function* (request: Request) {
  const code = yield* Schema.decodeEffect(Schema.fromJsonString(ConnectCodeRegistration))(
    yield* requestText(request)
  );

  const sql = yield* SqliteClient;
  const now = yield* Clock.currentTimeMillis;

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* releaseStaleWhatsAppRoute({ user: code.user, now });

      if (yield* holdsWhatsAppRoute(code.user)) return refused();
      const routed = routedAttempt("whatsapp_consent_exchanges.id");

      yield* sql.unsafe(
        "DELETE FROM whatsapp_consent_exchanges WHERE connect_user=? AND NOT " + routed.sql,
        [code.user, ...routed.params]
      );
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
      const accepted =
        yield* sql`SELECT 1 FROM whatsapp_consent_exchanges WHERE id=${reservation.exchange} AND connect_user=${reservation.user} AND decision='accepted' AND portfolio=${portfolio} AND bsuid=${bsuid} AND connect_expires_at_ms>${now}`;

      if (accepted.length !== 1) return refused();

      const existing = yield* findWhatsAppRoute(reservation.caller);

      if (
        Option.exists(
          existing,
          (route) => route.user === reservation.user && route.attempt === reservation.exchange
        )
      ) {
        return noContent();
      }

      const reserved = yield* reserveWhatsAppRoute({
        portfolio,
        bsuid,
        user: reservation.user,
        attempt: reservation.exchange,
      });

      return reserved ? noContent() : refused();
    })
  );
});

export const settleConnection = Effect.fn(function* (request: Request) {
  const settlement = yield* Schema.decodeEffect(Schema.fromJsonString(ConnectionSettlement))(
    yield* requestText(request)
  );

  const sql = yield* SqliteClient;

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`DELETE FROM whatsapp_connect_codes WHERE user_id=${settlement.user}`;

      return yield* ConnectionSettlement.match(settlement, {
        Committed: ({ user, exchange }) =>
          Effect.gen(function* () {
            if (yield* establishWhatsAppRoute({ user, attempt: exchange })) return noContent();

            const held = yield* findWhatsAppRouteForAttempt({ user, attempt: exchange });

            return Option.isNone(held) ? missing() : refused();
          }),
        Cancelled: ({ user, exchange }) =>
          Option.match(exchange, {
            onNone: () =>
              Effect.gen(function* () {
                const routed = routedAttempt("whatsapp_consent_exchanges.id");

                yield* releaseUnestablishedWhatsAppRoute(user);
                yield* sql.unsafe(
                  "DELETE FROM whatsapp_consent_exchanges WHERE connect_user=? AND NOT " +
                    routed.sql,
                  [user, ...routed.params]
                );

                return noContent();
              }),
            onSome: (attempt) =>
              Effect.gen(function* () {
                yield* releaseWhatsAppRoute({ user, attempt });
                yield* sql`DELETE FROM whatsapp_consent_exchanges WHERE id=${attempt} AND connect_user=${user}`;

                return noContent();
              }),
          }),
      });
    })
  );
});

export const restoreConnection = Effect.fn(function* (request: Request) {
  const restoration = yield* Schema.decodeEffect(Schema.fromJsonString(ConnectionReservation))(
    yield* requestText(request)
  );

  const sql = yield* SqliteClient;

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`DELETE FROM whatsapp_connect_codes WHERE user_id=${restoration.user}`;

      const existing = yield* findWhatsAppRouteForAttempt({
        user: restoration.user,
        attempt: restoration.exchange,
      });

      if (Option.isSome(existing)) {
        return (yield* establishWhatsAppRoute({
          user: restoration.user,
          attempt: restoration.exchange,
        }))
          ? noContent()
          : refused();
      }

      const reserved = yield* reserveWhatsAppRoute({
        portfolio: restoration.caller.portfolio,
        bsuid: restoration.caller.bsuid,
        user: restoration.user,
        attempt: restoration.exchange,
      });

      if (!reserved) return refused();

      return (yield* establishWhatsAppRoute({
        user: restoration.user,
        attempt: restoration.exchange,
      }))
        ? noContent()
        : missing();
    })
  );
});

const pageSize = 32;

export const drainCallerExpiry = Effect.fn(function* (now: number) {
  const sql = yield* SqliteClient;
  const pending = committedPendingAttempt("whatsapp_consent_exchanges.id");

  yield* sql.unsafe(
    "DELETE FROM whatsapp_consent_exchanges WHERE id IN(SELECT id FROM whatsapp_consent_exchanges WHERE expires_at_ms<=? AND NOT " +
      pending.sql +
      " ORDER BY expires_at_ms LIMIT ?)",
    [now, ...pending.params, pageSize]
  );
  yield* sql`DELETE FROM whatsapp_consent_sends WHERE inbound IN(SELECT inbound FROM whatsapp_consent_sends WHERE expires_at_ms<=${now} ORDER BY expires_at_ms LIMIT ${pageSize})`;
  yield* sql`DELETE FROM whatsapp_connect_codes WHERE digest IN(SELECT digest FROM whatsapp_connect_codes WHERE expires_at_ms<=${now} ORDER BY expires_at_ms LIMIT ${pageSize})`;
});

export const forgetCallers = Effect.fn(function* (user: UserId) {
  const sql = yield* SqliteClient;
  const callers = callersRoutedTo(user);

  const sends = yield* sql.unsafe(
    "DELETE FROM whatsapp_consent_sends WHERE inbound IN(SELECT inbound FROM whatsapp_consent_sends WHERE (portfolio,bsuid) IN(" +
      callers.sql +
      ") LIMIT ?) RETURNING 1",
    [...callers.params, pageSize]
  );

  const exchanges =
    yield* sql`DELETE FROM whatsapp_consent_exchanges WHERE id IN(SELECT id FROM whatsapp_consent_exchanges WHERE user_id=${user} OR connect_user=${user} LIMIT ${pageSize}) RETURNING 1`;

  const codes = yield* sql`DELETE FROM whatsapp_connect_codes WHERE user_id=${user} RETURNING 1`;

  return sends.length < pageSize && exchanges.length < pageSize && codes.length < pageSize;
});
