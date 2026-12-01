import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Effect, Option, Schema } from "effect";
import {
  E164PhoneNumber,
  type UserId,
  WhatsAppBusinessPhoneNumberId,
  WhatsAppBusinessPortfolioId,
  WhatsAppBusinessScopedUserId,
} from "../../../src/core/identity/contract";

const WhatsAppContact = Schema.Struct({
  portfolio: WhatsAppBusinessPortfolioId,
  bsuid: WhatsAppBusinessScopedUserId,
  endpoint: WhatsAppBusinessPhoneNumberId,
  sandbox_phone: Schema.OptionFromNullOr(E164PhoneNumber),
});

export type WhatsAppContact = typeof WhatsAppContact.Type;

export const latestWhatsAppContact = Effect.fn(function* (user: UserId) {
  const sql = yield* SqliteClient;

  const [row] =
    yield* sql`SELECT i.portfolio,i.bsuid,i.endpoint,i.sandbox_phone FROM hosted_whatsapp_inbound i JOIN users u ON u.id=i.user_id AND u.whatsapp_portfolio_id=i.portfolio AND u.whatsapp_bsuid=i.bsuid WHERE i.user_id=${user} ORDER BY i.occurred_ms DESC LIMIT 1`;

  return row === undefined
    ? Option.none()
    : Option.some(yield* Schema.decodeUnknownEffect(WhatsAppContact)(row));
});
