import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Clock, Effect } from "effect";
import { TranscriptText } from "../../../src/core/agent/contract";
import type { UserId } from "../../../src/core/identity/contract";
import type { WhatsAppNoticeEnvironment } from "../../agent/contract";
import { sendWhatsAppNotice } from "../../agent/operations";
import { preserveStoreAlarm, withStoreCapacity } from "../../runtime/sqlite/operations";

export const unsupportedNoticeRetentionMs = 86_400_000;

const dailyNotices = 3;

const unsupportedSender = TranscriptText.make(
  "Recibí el correo que reenviaste, pero todavía no reconozco correos de ese remitente, así que no lo guardé. Consulta los bancos compatibles en https://docs.fidyapp.com/correo/gmail"
);

const claim = Effect.fn(function* (user: UserId, digest: string, now: number) {
  const sql = yield* SqliteClient;

  const claimed =
    yield* sql`INSERT INTO unsupported_sender_notices(user_id,digest,claimed_ms) SELECT ${user},${digest},${now} WHERE (SELECT count(*) FROM unsupported_sender_notices WHERE user_id=${user} AND claimed_ms>${now - unsupportedNoticeRetentionMs})<${dailyNotices} ON CONFLICT DO NOTHING RETURNING 1`;

  return claimed.length === 1;
});

export const explainUnsupportedSender = Effect.fn(function* (
  input: Readonly<{
    user: UserId;
    digest: string;
    env: WhatsAppNoticeEnvironment;
    storage: DurableObjectStorage;
  }>
) {
  const now = yield* Clock.currentTimeMillis;

  if (!(yield* withStoreCapacity("growth")(claim(input.user, input.digest, now)))) return;
  yield* preserveStoreAlarm(input.storage, now + unsupportedNoticeRetentionMs);
  yield* sendWhatsAppNotice({
    user: input.user,
    text: unsupportedSender,
    env: input.env,
    component: "forwarded-email",
  });
});
