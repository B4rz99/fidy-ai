import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { type Cause, Clock, Effect, Option, Result, Schema } from "effect";
import type { UserId } from "../../../src/identity/model.pure";
import {
  WhatsAppBusinessPhoneNumberId,
  WhatsAppBusinessPortfolioId,
  WhatsAppBusinessScopedUserId,
} from "../../../src/identity/model.pure";
import { WhatsAppProviderMessageId } from "../../../src/provider-evidence/model.pure";
import {
  type DuePinnedSignup,
  callersRoutedTo,
  committedPendingAttempt,
  routedAttempt,
} from "../../../src/directory/directory-contract";
import {
  confirmWhatsAppRoute,
  deferPinnedSignup,
  duePinnedSignups,
  establishWhatsAppRoute,
  findWhatsAppRoute,
  findWhatsAppRouteForAttempt,
  holdsWhatsAppRoute,
  releaseCommittedWhatsAppRoute,
  releaseStaleWhatsAppRoute,
  releaseUnestablishedWhatsAppRoute,
  releaseWhatsAppRoute,
  reserveWhatsAppRoute,
} from "../../../src/directory/directory";
import {
  CallerUnavailable,
  ConnectCodeRegistration,
  SignupReservation,
  WhatsAppConnectionReservation,
  WhatsAppConnectionSettlement,
  localSignupUrl,
} from "../contract";

const noContent = (): Response => new Response(null, { status: 204 });

const refusedStatus = 409;

const refused = (): Response => new Response(null, { status: refusedStatus });

const missing = (): Response => new Response(null, { status: 404 });

const retryBaseMs = 60_000;

const retryMaxMs = 3_600_000;

const retryAttemptCap = 6;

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
  const reservation = yield* Schema.decodeEffect(
    Schema.fromJsonString(WhatsAppConnectionReservation)
  )(yield* requestText(request));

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
  const settlement = yield* Schema.decodeEffect(
    Schema.fromJsonString(WhatsAppConnectionSettlement)
  )(yield* requestText(request));

  const sql = yield* SqliteClient;

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`DELETE FROM whatsapp_connect_codes WHERE user_id=${settlement.user}`;

      return yield* WhatsAppConnectionSettlement.match(settlement, {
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
  const restoration = yield* Schema.decodeEffect(
    Schema.fromJsonString(WhatsAppConnectionReservation)
  )(yield* requestText(request));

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

const PinnedExchange = Schema.Struct({
  portfolio: WhatsAppBusinessPortfolioId,
  bsuid: WhatsAppBusinessScopedUserId,
  endpoint: WhatsAppBusinessPhoneNumberId,
  disclosure_json: Schema.String,
  disclosure_message: WhatsAppProviderMessageId,
  decision_message: WhatsAppProviderMessageId,
  decided_at_ms: Schema.Int,
  decision_received_at_ms: Schema.Int,
});

const retryDelay = (attempts: number): number =>
  Math.min(retryMaxMs, retryBaseMs * 2 ** Math.min(attempts, retryAttemptCap));

const deferPinned = (route: DuePinnedSignup, now: number): ReturnType<typeof deferPinnedSignup> =>
  deferPinnedSignup({
    user: route.user,
    attempt: route.attempt,
    retryAt: now + retryDelay(route.attempts),
  });

const retryPinnedSignup = Effect.fn(function* (
  users: Pick<DurableObjectNamespace, "getByName">,
  route: DuePinnedSignup,
  now: number
) {
  const sql = yield* SqliteClient;

  const [raw] =
    yield* sql`SELECT portfolio,bsuid,endpoint,disclosure_json,disclosure_message,decision_message,decided_at_ms,decision_received_at_ms FROM whatsapp_consent_exchanges WHERE id=${route.attempt} AND user_id=${route.user} AND decision='accepted'`;

  if (raw === undefined) {
    yield* Effect.logWarning({
      component: "onboarding",
      operation: "retryPinnedSignup",
      outcome: "exchange_missing",
    });

    yield* deferPinned(route, now);

    return;
  }

  const exchange = yield* Schema.decodeUnknownEffect(PinnedExchange)(raw);

  const body = yield* Schema.encodeEffect(Schema.fromJsonString(SignupReservation))({
    user: route.user,
    caller: { portfolio: exchange.portfolio, bsuid: exchange.bsuid, endpoint: exchange.endpoint },
    consent: {
      exchange: route.attempt,
      disclosure: exchange.disclosure_json,
      disclosureMessage: exchange.disclosure_message,
      decisionMessage: exchange.decision_message,
      decidedAt: exchange.decided_at_ms,
      receivedAt: exchange.decision_received_at_ms,
    },
  });

  const created = yield* Effect.tryPromise({
    try: (signal) =>
      users.getByName(route.user).fetch(localSignupUrl, { method: "POST", body, signal }),
    catch: (cause) => new CallerUnavailable({ cause }),
  }).pipe(Effect.result);

  if (Result.isSuccess(created) && created.success.ok) {
    yield* confirmWhatsAppRoute({ user: route.user, attempt: route.attempt });
    yield* establishWhatsAppRoute({ user: route.user, attempt: route.attempt });

    return;
  }

  if (Result.isSuccess(created) && created.success.status === refusedStatus) {
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* releaseCommittedWhatsAppRoute({ user: route.user, attempt: route.attempt });
        yield* sql`DELETE FROM whatsapp_consent_exchanges WHERE id=${route.attempt}`;
      })
    );

    return;
  }

  yield* Effect.logWarning({
    component: "onboarding",
    operation: "retryPinnedSignup",
    outcome: "deferred",
    cause: Result.isFailure(created) ? created.failure : created.success.status,
  });

  yield* deferPinned(route, now);
});

const deferAfterFailure = Effect.fn(function* (
  route: DuePinnedSignup,
  now: number,
  cause: Cause.Cause<unknown>
) {
  yield* Effect.logWarning({
    component: "onboarding",
    operation: "retryPinnedSignup",
    cause,
  });

  yield* deferPinned(route, now).pipe(
    Effect.catchCause((deferCause) =>
      Effect.logWarning({
        component: "onboarding",
        operation: "deferPinnedSignup",
        cause: deferCause,
      })
    )
  );
});

export const retryPinnedSignups = Effect.fn(function* (
  users: Pick<DurableObjectNamespace, "getByName">
) {
  const now = yield* Clock.currentTimeMillis;
  const routes = yield* duePinnedSignups(now, pageSize);

  yield* Effect.forEach(
    routes,
    (route) =>
      retryPinnedSignup(users, route, now).pipe(
        Effect.catchCause((cause) => deferAfterFailure(route, now, cause))
      ),
    { concurrency: 1, discard: true }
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
