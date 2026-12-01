import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Effect } from "effect";
import type { UserId } from "../../../src/core/identity/contract";

export const gmailForwardingGuide = "https://docs.fidyapp.com/correo/gmail";

export type NoticeClaim = "claimed" | "repeated" | "limited";

export const noticeDayMs = 86_400_000;

type NoticeTable = "gmail_forwarding_confirmations" | "unsupported_sender_notices";

export const claimDailyNotice = Effect.fn(function* (
  input: Readonly<{
    table: NoticeTable;
    user: UserId;
    digest: string;
    now: number;
    limit: number;
  }>
) {
  const sql = yield* SqliteClient;
  const { table, user, digest, now } = input;

  const inserted = yield* sql.unsafe(
    `INSERT INTO ${table}(user_id,digest,claimed_ms) SELECT ?,?,? WHERE (SELECT count(*) FROM ${table} WHERE user_id=? AND claimed_ms>?)<? ON CONFLICT DO NOTHING RETURNING 1`,
    [user, digest, now, user, now - noticeDayMs, input.limit]
  );

  if (inserted.length === 1) return "claimed" satisfies NoticeClaim;

  const [prior] = yield* sql.unsafe(`SELECT 1 FROM ${table} WHERE user_id=? AND digest=?`, [
    user,
    digest,
  ]);

  return (prior === undefined ? "limited" : "repeated") satisfies NoticeClaim;
});
