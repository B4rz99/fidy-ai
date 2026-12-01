import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Effect, Option, Schema } from "effect";
import {
  UserId,
  type WhatsAppBusinessPortfolioId,
  type WhatsAppBusinessScopedUserId,
} from "../../../src/core/identity/contract";

type Caller = Readonly<{
  portfolio: WhatsAppBusinessPortfolioId;
  bsuid: WhatsAppBusinessScopedUserId;
}>;

type Attempt = Readonly<{ user: UserId; attempt: string }>;

const RouteRow = Schema.Struct({
  user_id: UserId,
  attempt_id: Schema.String,
  established: Schema.Literals([0, 1]),
  fenced: Schema.Literals([0, 1]),
});

export const findWhatsAppRoute = Effect.fn(function* (caller: Caller) {
  const sql = yield* SqliteClient;

  const [raw] =
    yield* sql`SELECT w.user_id,w.attempt_id,w.established,EXISTS(SELECT 1 FROM erasure_barriers b WHERE b.user_id=w.user_id) AS fenced FROM whatsapp_routes w WHERE w.portfolio=${caller.portfolio} AND w.bsuid=${caller.bsuid}`;

  if (raw === undefined) return Option.none();
  const row = yield* Schema.decodeUnknownEffect(RouteRow)(raw);

  return Option.some({
    user: row.user_id,
    attempt: row.attempt_id,
    established: row.established === 1,
    fenced: row.fenced === 1,
  });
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

export const establishWhatsAppRoute = Effect.fn(function* ({ user, attempt }: Attempt) {
  const sql = yield* SqliteClient;

  const established =
    yield* sql`UPDATE whatsapp_routes SET established=1 WHERE user_id=${user} AND attempt_id=${attempt} AND NOT EXISTS(SELECT 1 FROM erasure_barriers WHERE user_id=${user}) RETURNING 1`;

  return established.length === 1;
});

export const releaseWhatsAppRoute = Effect.fn(function* ({ user, attempt }: Attempt) {
  const sql = yield* SqliteClient;
  yield* sql`DELETE FROM whatsapp_routes WHERE user_id=${user} AND attempt_id=${attempt} AND established=0 AND NOT EXISTS(SELECT 1 FROM erasure_barriers WHERE user_id=${user})`;
});
