import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Clock, Effect, Option, Redacted, Result } from "effect";
import { HttpClient } from "effect/http";
import type { UserId } from "../../../src/core/identity/contract";
import { gmailForwardingConfirmedSender } from "../../../src/shell/channels/whatsapp/runtime";
import { GmailForwardingHttp } from "../../../src/shell/outbound-http/operations";
import { latestWhatsAppContact } from "../../agent/operations";
import { preserveStoreAlarm, withStoreCapacity } from "../../runtime/sqlite/operations";

export const gmailConfirmationRetentionMs = 604_800_000;

const dayMs = 86_400_000;

const dailyConfirmations = 5;

type NoticeEnvironment = Readonly<{ KAPSO_API_KEY: string }> &
  Partial<Readonly<{ WHATSAPP_SANDBOX_PHONE_NUMBER_ID: string }>>;

type Confirmation = Readonly<{
  user: UserId;
  digest: string;
  confirmation: URL;
  env: NoticeEnvironment;
  storage: DurableObjectStorage;
}>;

const claim = Effect.fn(function* (user: UserId, digest: string, now: number) {
  const sql = yield* SqliteClient;

  const [prior] =
    yield* sql`SELECT 1 FROM gmail_forwarding_confirmations WHERE user_id=${user} AND digest=${digest}`;

  if (prior !== undefined) return "repeated" as const;

  const inserted =
    yield* sql`INSERT INTO gmail_forwarding_confirmations(user_id,digest,claimed_ms) SELECT ${user},${digest},${now} WHERE (SELECT count(*) FROM gmail_forwarding_confirmations WHERE user_id=${user} AND claimed_ms>${now - dayMs})<${dailyConfirmations} RETURNING 1`;

  return inserted.length === 1 ? ("claimed" as const) : ("limited" as const);
});

const release = Effect.fn(function* (user: UserId, digest: string) {
  const sql = yield* SqliteClient;
  yield* withStoreCapacity("required")(
    sql`DELETE FROM gmail_forwarding_confirmations WHERE user_id=${user} AND digest=${digest}`
  );
});

const notify = Effect.fn(function* (user: UserId, env: NoticeEnvironment) {
  const contact = yield* latestWhatsAppContact(user);

  if (Option.isNone(contact)) {
    return yield* Effect.logWarning({
      component: "gmail-forwarding",
      outcome: "notice_not_sent",
      reason: "no_whatsapp_contact",
    });
  }

  const send = gmailForwardingConfirmedSender({
    apiKey: Redacted.make(env.KAPSO_API_KEY),
    httpClient: yield* HttpClient.HttpClient,
    sandboxPhoneNumberId: Option.filter(
      Option.fromUndefinedOr(env.WHATSAPP_SANDBOX_PHONE_NUMBER_ID),
      (id) => id.length > 0
    ),
  });

  const sent = yield* Effect.result(
    send({
      recipient: contact.value.bsuid,
      sandboxPhone: contact.value.sandbox_phone,
      businessPhoneNumberId: contact.value.endpoint,
    })
  );

  if (Result.isFailure(sent)) {
    yield* Effect.logWarning({
      component: "gmail-forwarding",
      outcome: "notice_not_sent",
      reason: sent.failure.safeReason,
    });
  }
});

export const confirmGmailForwarding = Effect.fn(function* ({
  user,
  digest,
  confirmation,
  env,
  storage,
}: Confirmation) {
  const now = yield* Clock.currentTimeMillis;
  const claimed = yield* withStoreCapacity("growth")(claim(user, digest, now));

  if (claimed !== "claimed") return claimed === "repeated" ? "accepted" : "refused";
  yield* preserveStoreAlarm(storage, now + gmailConfirmationRetentionMs);
  const gmail = yield* GmailForwardingHttp;
  const confirmed = yield* Effect.result(gmail.confirm(confirmation));

  if (Result.isFailure(confirmed) || !confirmed.success) {
    yield* release(user, digest);

    return Result.isFailure(confirmed) ? yield* confirmed.failure : "refused";
  }

  yield* notify(user, env);

  return "accepted";
});
