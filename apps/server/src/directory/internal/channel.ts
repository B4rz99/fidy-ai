import { Clock, Duration, Effect, Option, Predicate, Schema } from "effect";
import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { FrozenChannelApproval, localChannelApprovalUrl } from "~/directory/directory-contract";
import {
  type BrowserLoginPublicCode,
  ConfirmationNumberChallenge,
  LoginConfirmationId,
  browserLoginPairingLifetime,
  maximumWrongVerifierAttempts,
} from "~/browser-login/model.pure";
import { shuffleConfirmationNumbers } from "~/browser-login/browser-login";
import {
  CallerAnswer,
  type CallerInbound,
  type CallerInboundContent,
} from "~/onboarding/onboarding-contract";
import { newId } from "~/secret-material/secret-material";
import { withStoreCapacity } from "~/runtime/sqlite/sqlite";
import { UserId } from "~/identity/model.pure";
import { chargeBootstrapWindows, whatsAppSendWindow } from "./admission";

const unavailableStatus = 500;

const confirmationsPerUser = 5;

const pairingLifetimeMs = Duration.toMillis(browserLoginPairingLifetime);

const messageTimePrecisionMs = 1000;

const answer = (value: CallerAnswer): Effect.Effect<Response, Schema.SchemaError> =>
  Effect.map(Schema.encodeEffect(CallerAnswer)(value), (body) => Response.json(body));

const settled = CallerAnswer.cases.Answered.make({ outcome: "settled" });

const conflict = CallerAnswer.cases.Answered.make({ outcome: "conflict" });

const limited = CallerAnswer.cases.Answered.make({ outcome: "limited" });

const chargeLoginMessages = (
  user: UserId,
  limit: number
): ReturnType<typeof chargeBootstrapWindows> =>
  chargeBootstrapWindows([
    whatsAppSendWindow,
    { scope: "login:" + user, limit, duration: pairingLifetimeMs },
  ]);

const StoredChallenge = Schema.fromJsonString(ConfirmationNumberChallenge);

export const channelApprovalEvidence = Effect.fn(function* (id: string) {
  const sql = yield* SqliteClient;

  const [record] =
    yield* sql`SELECT a.id,a.user_id,a.pairing_id,a.portfolio,a.bsuid,a.endpoint,a.message,a.occurred_ms,a.received_ms,p.ordinal,p.verifier_digest,p.last_poll_ms,p.minimum_poll_seconds,p.expires_at_ms,p.wrong_attempts FROM channel_approvals a JOIN browser_pairings p ON p.id=a.pairing_id AND p.user_id=a.user_id WHERE a.id=${id}`;

  return yield* Schema.decodeUnknownEffect(Schema.NullOr(FrozenChannelApproval))(record ?? null);
});

const RequestedPairing = Schema.Struct({
  id: Schema.String,
  user_id: UserId,
  confirmation_number_challenge: StoredChallenge,
});

export const requestChannelConfirmation = Effect.fn(function* (
  inbound: CallerInbound,
  code: BrowserLoginPublicCode
) {
  const sql = yield* SqliteClient;
  const { portfolio, bsuid, endpoint } = inbound.caller;

  const result = yield* Effect.gen(function* () {
    const current = yield* Clock.currentTimeMillis;

    const repeated =
      yield* sql`SELECT 1 FROM channel_confirmations WHERE portfolio=${portfolio} AND message=${inbound.message}`;

    if (repeated.length > 0) return settled;

    const [raw] =
      yield* sql`SELECT p.id,r.user_id,p.confirmation_number_challenge FROM browser_pairings p JOIN whatsapp_routes r ON r.portfolio=${portfolio} AND r.bsuid=${bsuid} AND r.established=1 WHERE p.public_code=${code} AND p.user_id IS NULL AND p.wrong_attempts<${maximumWrongVerifierAttempts} AND p.expires_at_ms>${current} AND p.expires_at_ms>${inbound.occurredAt} AND p.expires_at_ms<${inbound.occurredAt + pairingLifetimeMs + messageTimePrecisionMs}`;

    if (raw === undefined) return conflict;
    const pairing = yield* Schema.decodeUnknownEffect(RequestedPairing)(raw);

    if (Option.isSome(yield* chargeLoginMessages(pairing.user_id, confirmationsPerUser))) {
      const refusedAgain = yield* chargeLoginMessages(pairing.user_id, confirmationsPerUser + 1);

      return Option.isSome(refusedAgain)
        ? limited
        : CallerAnswer.cases.LoginReply.make({ kind: "limited" });
    }

    const confirmation = LoginConfirmationId.make(newId());
    yield* sql`INSERT INTO channel_confirmations(id,pairing_id,user_id,portfolio,bsuid,endpoint,message) VALUES(${confirmation},${pairing.id},${pairing.user_id},${portfolio},${bsuid},${endpoint},${inbound.message})`;

    return CallerAnswer.cases.ConfirmLogin.make({
      confirmation,
      publicCode: code,
      numbers: shuffleConfirmationNumbers(pairing.confirmation_number_challenge.offered),
    });
  }).pipe(withStoreCapacity("growth"));

  return yield* answer(result);
});

const StoredConfirmation = Schema.Struct({
  pairing_id: Schema.String,
  user_id: UserId,
  answered: Schema.Literals([0, 1]),
  live: Schema.Literals([0, 1]),
  approval_id: Schema.NullOr(Schema.String),
  confirmation_number_challenge: StoredChallenge,
});

const Approving = Schema.TaggedStruct("Approving", { id: Schema.String, user: UserId });

const claimAnswer = Effect.fn(function* (confirmation: LoginConfirmationId) {
  const sql = yield* SqliteClient;

  const claimed =
    yield* sql`UPDATE channel_confirmations SET answered_ms=${yield* Clock.currentTimeMillis} WHERE id=${confirmation} AND answered_ms IS NULL RETURNING 1`;

  return claimed.length === 1;
});

export const answerChannelConfirmation = Effect.fn(function* (
  inbound: CallerInbound,
  { confirmation, number }: typeof CallerInboundContent.cases.ConfirmationNumberTap.Type,
  users: Pick<DurableObjectNamespace, "getByName">
) {
  const sql = yield* SqliteClient;
  const { portfolio, bsuid, endpoint } = inbound.caller;

  const result = yield* Effect.gen(function* () {
    const current = yield* Clock.currentTimeMillis;

    const [raw] =
      yield* sql`SELECT c.pairing_id,c.user_id,c.answered_ms IS NOT NULL AS answered,p.confirmation_number_challenge,(p.user_id IS NULL AND p.wrong_attempts<${maximumWrongVerifierAttempts} AND p.expires_at_ms>${current} AND p.expires_at_ms>${inbound.occurredAt}) AS live,(SELECT a.id FROM channel_approvals a WHERE a.pairing_id=p.id AND a.portfolio=${portfolio} AND a.message=${inbound.message}) AS approval_id FROM channel_confirmations c JOIN browser_pairings p ON p.id=c.pairing_id JOIN whatsapp_routes r ON r.portfolio=c.portfolio AND r.bsuid=c.bsuid AND r.user_id=c.user_id AND r.established=1 WHERE c.id=${confirmation} AND c.portfolio=${portfolio} AND c.bsuid=${bsuid} AND c.endpoint=${endpoint}`;

    if (raw === undefined) return conflict;
    const stored = yield* Schema.decodeUnknownEffect(StoredConfirmation)(raw);

    if (stored.answered === 1) return settled;

    if (stored.approval_id !== null) {
      return Approving.make({ id: stored.approval_id, user: stored.user_id });
    }

    if (stored.live === 0) return conflict;

    if (number !== stored.confirmation_number_challenge.matching) {
      yield* sql`UPDATE browser_pairings SET wrong_attempts=${maximumWrongVerifierAttempts} WHERE id=${stored.pairing_id}`;
      yield* claimAnswer(confirmation);

      return CallerAnswer.cases.LoginReply.make({ kind: "refused" });
    }

    const id = newId();
    yield* sql`INSERT INTO channel_approvals(id,pairing_id,user_id,portfolio,bsuid,endpoint,message,occurred_ms,received_ms) VALUES(${id},${stored.pairing_id},${stored.user_id},${portfolio},${bsuid},${endpoint},${inbound.message},${inbound.occurredAt},${inbound.receivedAt})`;
    yield* sql`UPDATE browser_pairings SET user_id=${stored.user_id} WHERE id=${stored.pairing_id}`;

    return Approving.make({ id, user: stored.user_id });
  }).pipe(withStoreCapacity("growth"));

  if (!Predicate.isTagged(result, "Approving")) return yield* answer(result);

  const approval = yield* Effect.tryPromise((signal) =>
    users
      .getByName(result.user)
      .fetch(localChannelApprovalUrl, { method: "POST", body: result.id, signal })
  );

  if (approval.status >= unavailableStatus) return approval;

  const first = yield* claimAnswer(confirmation).pipe(withStoreCapacity("required"));

  if (!approval.ok) return yield* answer(conflict);

  return yield* answer(first ? CallerAnswer.cases.LoginReply.make({ kind: "approved" }) : settled);
});
