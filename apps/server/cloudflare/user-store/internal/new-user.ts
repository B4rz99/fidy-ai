import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Effect, Option } from "effect";
import type { UserId } from "../../../src/core/identity/contract";

const trialLengthMs = 604_800_000;

export type WhatsAppSignupIdentity = Readonly<{
  portfolio: string;
  bsuid: string;
  endpoint: string;
  verifiedAt: number;
}>;

export const insertRegisteredUser = Effect.fn(function* (
  input: Readonly<{ id: UserId; now: number; whatsapp: Option.Option<WhatsAppSignupIdentity> }>
) {
  const sql = yield* SqliteClient;
  const { id, now } = input;
  const ends = now + trialLengthMs;

  return yield* Option.match(input.whatsapp, {
    onNone: () =>
      sql`INSERT INTO users(id,service_market,locale,time_zone,created_at_ms,trial_started_at_ms,trial_ends_at_ms,lifetime_registered) VALUES(${id},'CO','es-CO','America/Bogota',${now},${now},${ends},1) RETURNING 1`,
    onSome: (whatsapp) =>
      sql`INSERT INTO users(id,service_market,locale,time_zone,created_at_ms,trial_started_at_ms,trial_ends_at_ms,whatsapp_portfolio_id,whatsapp_bsuid,whatsapp_endpoint,whatsapp_verified_at_ms,lifetime_registered) VALUES(${id},'CO','es-CO','America/Bogota',${now},${now},${ends},${whatsapp.portfolio},${whatsapp.bsuid},${whatsapp.endpoint},${whatsapp.verifiedAt},1) RETURNING 1`,
  });
});
