import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Clock, Effect, Option, Schema } from "effect";
import { PendingConsentExchangeId } from "../../../src/core/consent/contract";
import {
  UserId,
  type WhatsAppBusinessPortfolioId,
  type WhatsAppBusinessScopedUserId,
} from "../../../src/core/identity/contract";
import type { DuePinnedSignup } from "../contract";

type Caller = Readonly<{
  portfolio: WhatsAppBusinessPortfolioId;
  bsuid: WhatsAppBusinessScopedUserId;
}>;

type Attempt = Readonly<{ user: UserId; attempt: PendingConsentExchangeId }>;

const RouteRow = Schema.Struct({
  user_id: UserId,
  attempt_id: Schema.String,
  established: Schema.Literals([0, 1]),
  committed: Schema.Literals([0, 1]),
  confirmed: Schema.Literals([0, 1]),
  fenced: Schema.Literals([0, 1]),
});

type Route = Readonly<{
  user: UserId;
  attempt: string;
  established: boolean;
  committed: boolean;
  confirmed: boolean;
  fenced: boolean;
}>;

const routeSelect =
  "SELECT w.user_id,w.attempt_id,w.established,w.committed,w.confirmed,EXISTS(SELECT 1 FROM erasure_barriers b WHERE b.user_id=w.user_id) AS fenced FROM whatsapp_routes w";

const routeOf = (raw: unknown): Effect.Effect<Option.Option<Route>, Schema.SchemaError> =>
  Effect.gen(function* () {
    if (raw === undefined) return Option.none();

    const row = yield* Schema.decodeUnknownEffect(RouteRow)(raw);

    return Option.some({
      user: row.user_id,
      attempt: row.attempt_id,
      established: row.established === 1,
      committed: row.committed === 1,
      confirmed: row.confirmed === 1,
      fenced: row.fenced === 1,
    });
  });

export const findWhatsAppRoute = Effect.fn(function* (caller: Caller) {
  const sql = yield* SqliteClient;

  const [raw] = yield* sql.unsafe(routeSelect + " WHERE w.portfolio=? AND w.bsuid=?", [
    caller.portfolio,
    caller.bsuid,
  ]);

  return yield* routeOf(raw);
});

export const findWhatsAppRouteForAttempt = Effect.fn(function* ({ user, attempt }: Attempt) {
  const sql = yield* SqliteClient;

  const [raw] = yield* sql.unsafe(routeSelect + " WHERE w.user_id=? AND w.attempt_id=?", [
    user,
    attempt,
  ]);

  return yield* routeOf(raw);
});

export const holdsWhatsAppRoute = Effect.fn(function* (user: UserId) {
  const sql = yield* SqliteClient;

  const held =
    yield* sql`SELECT 1 FROM whatsapp_routes WHERE user_id=${user} UNION ALL SELECT 1 FROM erasure_barriers WHERE user_id=${user} LIMIT 1`;

  return held.length === 1;
});

export const reserveWhatsAppRoute = Effect.fn(function* (route: Caller & Attempt) {
  const sql = yield* SqliteClient;

  const reserved =
    yield* sql`INSERT INTO whatsapp_routes(portfolio,bsuid,user_id,attempt_id) SELECT ${route.portfolio},${route.bsuid},${route.user},${route.attempt} WHERE NOT EXISTS(SELECT 1 FROM whatsapp_routes WHERE user_id=${route.user}) AND NOT EXISTS(SELECT 1 FROM erasure_barriers WHERE user_id=${route.user}) ON CONFLICT DO NOTHING RETURNING 1`;

  return reserved.length === 1;
});

const initialRetryMs = 60_000;

export const commitWhatsAppRoute = Effect.fn(function* ({ user, attempt }: Attempt) {
  const sql = yield* SqliteClient;
  const retryAt = (yield* Clock.currentTimeMillis) + initialRetryMs;

  const committed =
    yield* sql`UPDATE whatsapp_routes SET committed=1,retry_at_ms=${retryAt},retry_attempts=0 WHERE user_id=${user} AND attempt_id=${attempt} AND established=0 AND committed=0 AND NOT EXISTS(SELECT 1 FROM erasure_barriers WHERE user_id=${user}) RETURNING 1`;

  return committed.length === 1;
});

export const confirmWhatsAppRoute = Effect.fn(function* ({ user, attempt }: Attempt) {
  const sql = yield* SqliteClient;

  const confirmed =
    yield* sql`UPDATE whatsapp_routes SET confirmed=1 WHERE user_id=${user} AND attempt_id=${attempt} AND established=0 AND committed=1 AND NOT EXISTS(SELECT 1 FROM erasure_barriers WHERE user_id=${user}) RETURNING 1`;

  return confirmed.length === 1;
});

export const establishWhatsAppRoute = Effect.fn(function* ({ user, attempt }: Attempt) {
  const sql = yield* SqliteClient;

  const established =
    yield* sql`UPDATE whatsapp_routes SET established=1 WHERE user_id=${user} AND attempt_id=${attempt} AND NOT EXISTS(SELECT 1 FROM erasure_barriers WHERE user_id=${user}) RETURNING 1`;

  return established.length === 1;
});

export const establishCommittedWhatsAppRoutes = Effect.fn(function* () {
  const sql = yield* SqliteClient;

  const established =
    yield* sql`UPDATE whatsapp_routes SET established=1 WHERE committed=1 AND confirmed=1 AND established=0 AND NOT EXISTS(SELECT 1 FROM erasure_barriers b WHERE b.user_id=whatsapp_routes.user_id) RETURNING 1`;

  return established.length;
});

const PinnedSignupRow = Schema.Struct({
  user_id: UserId,
  attempt_id: PendingConsentExchangeId,
  retry_attempts: Schema.Int,
});

export const duePinnedSignups = Effect.fn(function* (now: number, limit: number) {
  const sql = yield* SqliteClient;

  const rows = yield* Schema.decodeUnknownEffect(Schema.Array(PinnedSignupRow))(
    yield* sql`SELECT r.user_id,r.attempt_id,r.retry_attempts FROM whatsapp_routes r WHERE r.committed=1 AND r.confirmed=0 AND r.established=0 AND (r.retry_at_ms IS NULL OR r.retry_at_ms<=${now}) AND NOT EXISTS(SELECT 1 FROM erasure_barriers b WHERE b.user_id=r.user_id) ORDER BY r.retry_at_ms,r.rowid LIMIT ${limit}`
  );

  return rows.map((row): DuePinnedSignup => ({
    user: row.user_id,
    attempt: row.attempt_id,
    attempts: row.retry_attempts,
  }));
});

export const deferPinnedSignup = Effect.fn(function* ({
  user,
  attempt,
  retryAt,
}: Readonly<{ user: UserId; attempt: PendingConsentExchangeId; retryAt: number }>) {
  const sql = yield* SqliteClient;

  yield* sql`UPDATE whatsapp_routes SET retry_at_ms=${retryAt},retry_attempts=retry_attempts+1 WHERE user_id=${user} AND attempt_id=${attempt} AND committed=1 AND confirmed=0 AND established=0`;
});

export const releaseWhatsAppRoute = Effect.fn(function* ({ user, attempt }: Attempt) {
  const sql = yield* SqliteClient;

  yield* sql`DELETE FROM whatsapp_routes WHERE user_id=${user} AND attempt_id=${attempt} AND established=0 AND committed=0 AND NOT EXISTS(SELECT 1 FROM erasure_barriers WHERE user_id=${user})`;
});

export const releaseCommittedWhatsAppRoute = Effect.fn(function* ({ user, attempt }: Attempt) {
  const sql = yield* SqliteClient;

  yield* sql`DELETE FROM whatsapp_routes WHERE user_id=${user} AND attempt_id=${attempt} AND established=0 AND NOT EXISTS(SELECT 1 FROM erasure_barriers WHERE user_id=${user})`;
});

export const releaseUnestablishedWhatsAppRoute = Effect.fn(function* (user: UserId) {
  const sql = yield* SqliteClient;

  yield* sql`DELETE FROM whatsapp_routes WHERE user_id=${user} AND established=0 AND committed=0 AND NOT EXISTS(SELECT 1 FROM erasure_barriers WHERE user_id=${user})`;
});

export const releaseStaleWhatsAppRoute = Effect.fn(function* ({
  user,
  now,
}: Readonly<{ user: UserId; now: number }>) {
  const sql = yield* SqliteClient;

  yield* sql`DELETE FROM whatsapp_routes WHERE user_id=${user} AND established=0 AND committed=0 AND NOT EXISTS(SELECT 1 FROM erasure_barriers WHERE user_id=${user}) AND NOT EXISTS(SELECT 1 FROM whatsapp_consent_exchanges e WHERE e.id=whatsapp_routes.attempt_id AND e.expires_at_ms>${now})`;
});
