import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Clock, Effect, Result } from "effect";
import { TranscriptText } from "../../../src/core/agent/contract";
import type { UserId } from "../../../src/core/identity/contract";
import { GmailForwardingHttp } from "../../../src/shell/outbound-http/operations";
import type { WhatsAppNoticeEnvironment } from "../../agent/contract";
import { sendWhatsAppNotice } from "../../agent/runtime";
import { preserveStoreAlarm, withStoreCapacity } from "../../runtime/sqlite/operations";
import { claimDailyNotice, gmailForwardingGuide } from "./notice-claims";

export const gmailConfirmationRetentionMs = 604_800_000;

const dayMs = 86_400_000;

const dailyConfirmations = 5;

const gmailForwardingConfirmed = TranscriptText.make(
  "Confirmé la verificación de Gmail. Ahora crea el filtro de tus bancos con el paso 2 de la guía: " +
    gmailForwardingGuide
);

type Confirmation = Readonly<{
  user: UserId;
  digest: string;
  confirmation: URL;
  env: WhatsAppNoticeEnvironment;
  storage: DurableObjectStorage;
}>;

const release = Effect.fn(function* (user: UserId, digest: string) {
  const sql = yield* SqliteClient;
  yield* withStoreCapacity("required")(
    sql`DELETE FROM gmail_forwarding_confirmations WHERE user_id=${user} AND digest=${digest}`
  );
});

export const confirmGmailForwarding = Effect.fn(function* ({
  user,
  digest,
  confirmation,
  env,
  storage,
}: Confirmation) {
  const now = yield* Clock.currentTimeMillis;

  const claimed = yield* withStoreCapacity("growth")(
    claimDailyNotice({
      table: "gmail_forwarding_confirmations",
      user,
      digest,
      now,
      windowMs: dayMs,
      limit: dailyConfirmations,
    })
  );

  if (claimed !== "claimed") return claimed === "repeated" ? "accepted" : "refused";
  yield* preserveStoreAlarm(storage, now + gmailConfirmationRetentionMs);
  const gmail = yield* GmailForwardingHttp;
  const confirmed = yield* Effect.result(gmail.confirm(confirmation));

  if (Result.isFailure(confirmed) || !confirmed.success) {
    yield* release(user, digest);

    return Result.isFailure(confirmed) ? yield* confirmed.failure : "refused";
  }

  yield* sendWhatsAppNotice({
    user,
    text: gmailForwardingConfirmed,
    env,
    component: "gmail-forwarding",
  });

  return "accepted";
});
