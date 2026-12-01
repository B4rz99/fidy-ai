import { Clock, Effect } from "effect";
import { TranscriptText } from "../../../src/core/agent/contract";
import type { UserId } from "../../../src/core/identity/contract";
import type { WhatsAppNoticeEnvironment } from "../../agent/contract";
import { sendWhatsAppNotice } from "../../agent/runtime";
import { preserveStoreAlarm, withStoreCapacity } from "../../runtime/sqlite/operations";
import { claimDailyNotice, gmailForwardingGuide } from "./notice-claims";

export const unsupportedNoticeRetentionMs = 86_400_000;

const dailyNotices = 3;

const unsupportedSender = TranscriptText.make(
  "Recibí el correo que reenviaste, pero todavía no reconozco correos de ese remitente, así que no lo guardé. Consulta los bancos compatibles en " +
    gmailForwardingGuide
);

export const explainUnsupportedSender = Effect.fn(function* (
  input: Readonly<{
    user: UserId;
    digest: string;
    env: WhatsAppNoticeEnvironment;
    storage: DurableObjectStorage;
  }>
) {
  const now = yield* Clock.currentTimeMillis;

  const claimed = yield* withStoreCapacity("growth")(
    claimDailyNotice({
      table: "unsupported_sender_notices",
      user: input.user,
      digest: input.digest,
      now,
      windowMs: unsupportedNoticeRetentionMs,
      limit: dailyNotices,
    })
  );

  if (claimed !== "claimed") return;
  yield* preserveStoreAlarm(input.storage, now + unsupportedNoticeRetentionMs);
  yield* sendWhatsAppNotice({
    user: input.user,
    text: unsupportedSender,
    env: input.env,
    component: "forwarded-email",
  });
});
