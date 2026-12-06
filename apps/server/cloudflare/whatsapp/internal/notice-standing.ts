import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Effect, Schema } from "effect";
import type { UserId } from "../../../src/core/identity/contract";

const ForwardingAddressOutcome = Schema.Literals([
  "accepted",
  "rejected",
  "ambiguous",
  "window_closed",
  "withdrawn",
  "unreachable",
  "expired",
]);

const ForwardingAddressRow = Schema.Struct({
  outcome: Schema.NullOr(ForwardingAddressOutcome),
});

export type ForwardingAddressStanding = Readonly<{
  status: "none" | "unsettled" | "accepted" | "uncertain" | "failed";
}>;

export const forwardingAddressStanding = Effect.fn(function* (user: UserId) {
  const sql = yield* SqliteClient;

  const [row] = yield* Schema.decodeUnknownEffect(Schema.Array(ForwardingAddressRow))(
    yield* sql`SELECT outcome FROM whatsapp_notices WHERE user_id=${user} AND kind='ForwardingAddress' ORDER BY staged_ms DESC,rowid DESC LIMIT 1`
  );

  if (row?.outcome == null) {
    return { status: row === undefined ? "none" : "unsettled" } as const;
  }

  if (row.outcome === "accepted") return { status: "accepted" } as const;

  if (row.outcome === "ambiguous") return { status: "uncertain" } as const;

  return { status: "failed" } as const;
});
