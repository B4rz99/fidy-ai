import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Effect, Schema } from "effect";
import { UserId } from "../../../src/core/identity/contract";
import { OAuthConnectionId } from "../../../src/core/oauth-agents/contract";
import { liveOAuthConnectionCondition } from "../contract";

export const ExpiringOAuthConnection = Schema.Struct({
  id: OAuthConnectionId,
  user_id: UserId,
  expires_at_ms: Schema.Int,
});

export type ExpiringOAuthConnection = typeof ExpiringOAuthConnection.Type;

const liveOrdered =
  "FROM oauth_connections WHERE revoked_at_ms IS NULL AND expires_at_ms>? ORDER BY expires_at_ms,id LIMIT ?";

export const readLiveOAuthConnections = Effect.fn(function* ({
  now,
  limit,
}: Readonly<{ now: number; limit: number }>) {
  const sql = yield* SqliteClient;

  return yield* Schema.decodeUnknownEffect(Schema.Array(ExpiringOAuthConnection))(
    yield* sql.unsafe(`SELECT id,user_id,expires_at_ms ${liveOrdered}`, [now, limit])
  );
});

export const readExpiringOAuthConnections = Effect.fn(function* ({
  now,
  leadMs,
  limit,
}: Readonly<{ now: number; leadMs: number; limit: number }>) {
  const sql = yield* SqliteClient;

  return yield* Schema.decodeUnknownEffect(Schema.Array(ExpiringOAuthConnection))(
    yield* sql.unsafe(
      `SELECT id,user_id,expires_at_ms FROM oauth_connections WHERE revoked_at_ms IS NULL AND expires_at_ms>? AND expires_at_ms-?<=? ORDER BY expires_at_ms,id LIMIT ?`,
      [now, leadMs, now, limit]
    )
  );
});

export const liveOAuthConnection = Effect.fn(function* ({
  user,
  id,
  expiresAt,
  now,
}: Readonly<{ user: UserId; id: OAuthConnectionId; expiresAt: number; now: number }>) {
  const sql = yield* SqliteClient;
  const condition = liveOAuthConnectionCondition({ user, id, expiresAt, now });

  return (yield* sql.unsafe(condition.sql, condition.params)).length === 1;
});
