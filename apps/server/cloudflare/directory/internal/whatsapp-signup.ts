import { Clock, Data, DateTime, Effect, Option, Predicate, Schema } from "effect";
import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import {
  type WhatsAppBootstrapMessage,
  WhatsAppSignupReply,
  WhatsAppSignupReservation,
  WhatsAppSignupSent,
  WhatsAppWelcomeSent,
  localWhatsAppSignupUrl,
} from "../contract";
import { newId } from "../../secret-material/operations";
import { chargeBootstrapWindows } from "./admission";
import { drainBootstrapExpiry } from "./expiry";
import { withStoreCapacity } from "../../runtime/sqlite/operations";
import {
  ConsentInboundContent,
  ConsentIngressExchange,
  DisclosureSnapshot,
  PendingConsentExchangeId,
  Sha256Digest,
} from "../../../src/core/consent/contract";
import {
  canRecordConsentIngressDecision,
  decideConsentReply,
  draftPendingConsent,
} from "../../../src/core/consent/operations";
import { whatsappSignupDisclosure } from "../../../src/shell/consent/operations";
import { WhatsAppProviderMessageId } from "../../../src/core/provider-evidence/contract";
import { type UserId, WhatsAppBusinessPhoneNumberId } from "../../../src/core/identity/contract";

type SignupMessage = typeof WhatsAppBootstrapMessage.Type;

type Reservation = typeof WhatsAppSignupReservation.Type;

class WhatsAppSignupConflict extends Data.TaggedError("WhatsAppSignupConflict") {}

const noAction = (): Response => new Response(null, { status: 204 });

const conflict = (): Response => new Response(null, { status: 409 });

const unavailable = (): Response => new Response(null, { status: 503 });

const hourMs = 3_600_000;

const dayMs = 86_400_000;

const signupWindows = (
  message: SignupMessage
): ReadonlyArray<{
  scope: string;
  limit: number;
  duration: number;
}> => [
  { scope: "whatsapp-sends", limit: 1000, duration: hourMs },
  {
    scope: "wa:" + message.portfolio.length + ":" + message.portfolio + message.bsuid,
    limit: 6,
    duration: dayMs,
  },
];

const replyKind = Effect.fn(function* (message: SignupMessage) {
  if (!Predicate.isTagged(message.content, "Text")) return "invitation" as const;

  const content = Schema.decodeOption(ConsentInboundContent)(message.content);

  if (Option.isNone(content)) return "invitation" as const;
  const decision = yield* decideConsentReply(content.value);

  return Predicate.isTagged(decision, "Declined") ? ("declined" as const) : ("invitation" as const);
});

const ExchangeIdentity = Schema.Struct({ id: PendingConsentExchangeId });

const openExchange = Effect.fn(function* (message: SignupMessage, now: number) {
  const sql = yield* SqliteClient;
  yield* sql`DELETE FROM whatsapp_consent_exchanges WHERE portfolio=${message.portfolio} AND bsuid=${message.bsuid} AND decision IS NULL AND expires_at_ms<=${now}`;

  const [live] =
    yield* sql`SELECT id FROM whatsapp_consent_exchanges WHERE portfolio=${message.portfolio} AND bsuid=${message.bsuid} AND decision IS NULL`;

  if (live !== undefined) return (yield* Schema.decodeUnknownEffect(ExchangeIdentity)(live)).id;

  const disclosure = whatsappSignupDisclosure();

  const draft = yield* draftPendingConsent({
    id: PendingConsentExchangeId.make(newId()),
    disclosure,
    initiatingMessage: {
      channel: "whatsapp",
      provider: "kapso",
      providerMessageId: message.message,
    },
    createdAt: DateTime.makeUnsafe(now),
  });

  const snapshot = yield* Schema.encodeEffect(Schema.fromJsonString(DisclosureSnapshot))(
    draft.disclosure
  );

  yield* sql`INSERT INTO whatsapp_consent_exchanges(id,portfolio,bsuid,endpoint,initiating_message,initiating_digest,disclosure_json,created_at_ms,expires_at_ms) VALUES(${draft.id},${message.portfolio},${message.bsuid},${message.endpoint},${message.message},${message.digest},${snapshot},${now},${DateTime.toEpochMillis(draft.expiresAt)})`;

  return draft.id;
});

const ReplayedSend = Schema.Struct({ rejected: Schema.Literals([0, 1]) });

const replayed = Effect.fn(function* (message: SignupMessage) {
  const sql = yield* SqliteClient;

  const [send] =
    yield* sql`SELECT rejected FROM whatsapp_consent_sends WHERE inbound=${message.message} UNION ALL SELECT 0 FROM whatsapp_consent_exchanges WHERE decision_message=${message.message} LIMIT 1`;

  if (send === undefined) return Option.none<Response>();
  const { rejected } = yield* Schema.decodeUnknownEffect(ReplayedSend)(send);

  return Option.some(rejected === 1 ? conflict() : noAction());
});

const answerCaller = Effect.fn(function* (message: SignupMessage) {
  const sql = yield* SqliteClient;

  return yield* Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    yield* drainBootstrapExpiry(now);
    const replay = yield* replayed(message);

    if (Option.isSome(replay)) return replay.value;
    const refusal = yield* chargeBootstrapWindows(signupWindows(message));

    if (Option.isSome(refusal)) return refusal.value;
    const exchange = yield* openExchange(message, now);
    const kind = yield* replyKind(message);
    yield* sql`INSERT INTO whatsapp_consent_sends(inbound,exchange_id,kind) VALUES(${message.message},${exchange},${kind})`;

    if (kind === "declined") {
      yield* sql`UPDATE whatsapp_consent_exchanges SET decision='declined',decision_message=${message.message},decided_at_ms=${message.occurredAt},decision_received_at_ms=${message.receivedAt} WHERE id=${exchange} AND decision IS NULL`;
    }

    return Response.json(
      yield* Schema.encodeEffect(WhatsAppSignupReply)(
        WhatsAppSignupReply.cases.Answer.make({ exchange, kind })
      )
    );
  }).pipe(withStoreCapacity("growth"));
});

const DecisionCandidate = Schema.Struct({
  id: Schema.String,
  endpoint: WhatsAppBusinessPhoneNumberId,
  initiating_message: WhatsAppProviderMessageId,
  initiating_digest: Sha256Digest,
  disclosure_json: Schema.String,
  expires_at_ms: Schema.Int,
  outbound: WhatsAppProviderMessageId,
  sent_at_ms: Schema.Int,
});

const DecisionMessage = Schema.Struct({
  providerMessageId: WhatsAppProviderMessageId,
  bodySha256: Sha256Digest,
  businessPhoneNumberId: WhatsAppBusinessPhoneNumberId,
  occurredAtMs: Schema.Int,
  receivedAtMs: Schema.Int,
});

const IngressPhase = ConsentIngressExchange.fields.phase.pipe(Schema.toTaggedUnion("_tag"));

const ReplyContent = ConsentInboundContent.pipe(Schema.toTaggedUnion("_tag"));

const recordableDecision = Effect.fn(function* (
  candidate: typeof DecisionCandidate.Type,
  message: SignupMessage
) {
  const exchange: ConsentIngressExchange = {
    initiatingMessageId: candidate.initiating_message,
    initiatingBodySha256: candidate.initiating_digest,
    businessPhoneNumberId: candidate.endpoint,
    expiresAtMs: candidate.expires_at_ms,
    phase: IngressPhase.cases.AwaitingDecision.make({
      disclosureMessageId: candidate.outbound,
      disclosedAtMs: candidate.sent_at_ms,
      decisionNotBeforeMs: candidate.sent_at_ms,
    }),
  };

  const decided = yield* Schema.decodeEffect(DecisionMessage)({
    providerMessageId: message.message,
    bodySha256: message.digest,
    businessPhoneNumberId: message.endpoint,
    occurredAtMs: message.occurredAt,
    receivedAtMs: message.receivedAt,
  });

  const decision = yield* decideConsentReply(ReplyContent.cases.Choice.make({ choice: "accept" }));

  return (
    Predicate.isTagged(decision, "Accepted") &&
    canRecordConsentIngressDecision({ exchange, message: decided })
  );
});

const reserveUser = Effect.fn(function* (message: SignupMessage, replyTo: string) {
  const sql = yield* SqliteClient;

  return yield* Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;

    const [raw] =
      yield* sql`SELECT e.id,e.endpoint,e.initiating_message,e.initiating_digest,e.disclosure_json,e.expires_at_ms,s.outbound,s.sent_at_ms FROM whatsapp_consent_exchanges e JOIN whatsapp_consent_sends s ON s.exchange_id=e.id AND s.kind='invitation' AND s.outbound=${replyTo} WHERE e.portfolio=${message.portfolio} AND e.bsuid=${message.bsuid} AND e.decision IS NULL AND e.expires_at_ms>${now}`;

    if (raw === undefined) return Option.none<Reservation>();
    const candidate = yield* Schema.decodeUnknownEffect(DecisionCandidate)(raw);

    const recordable = yield* recordableDecision(candidate, message);

    if (!recordable) return yield* new WhatsAppSignupConflict();
    const userId = newId();

    const reserved =
      yield* sql`INSERT INTO whatsapp_routes(portfolio,bsuid,user_id,attempt_id) VALUES(${message.portfolio},${message.bsuid},${userId},${candidate.id}) ON CONFLICT DO NOTHING RETURNING 1`;

    if (reserved.length !== 1) return yield* new WhatsAppSignupConflict();
    yield* sql`UPDATE whatsapp_consent_exchanges SET decision='accepted',decision_message=${message.message},disclosure_message=${candidate.outbound},decided_at_ms=${message.occurredAt},decision_received_at_ms=${message.receivedAt},user_id=${userId} WHERE id=${candidate.id} AND decision IS NULL`;

    return Option.some(
      yield* Schema.decodeEffect(WhatsAppSignupReservation)({
        exchange: candidate.id,
        userId,
        portfolio: message.portfolio,
        bsuid: message.bsuid,
        endpoint: candidate.endpoint,
        disclosure: candidate.disclosure_json,
        disclosureMessage: candidate.outbound,
        decisionMessage: message.message,
        decidedAt: message.occurredAt,
        receivedAt: message.receivedAt,
      })
    );
  }).pipe(withStoreCapacity("growth"));
});

const pendingReservation = Effect.fn(function* (message: SignupMessage) {
  const sql = yield* SqliteClient;

  const [raw] =
    yield* sql`SELECT e.id AS exchange,e.user_id AS userId,e.portfolio,e.bsuid,e.endpoint,e.disclosure_json AS disclosure,e.disclosure_message AS disclosureMessage,e.decision_message AS decisionMessage,e.decided_at_ms AS decidedAt,e.decision_received_at_ms AS receivedAt FROM whatsapp_consent_exchanges e JOIN whatsapp_routes w ON w.portfolio=e.portfolio AND w.bsuid=e.bsuid AND w.user_id=e.user_id AND w.attempt_id=e.id WHERE e.portfolio=${message.portfolio} AND e.bsuid=${message.bsuid} AND e.decision='accepted' AND w.established=0`;

  return raw === undefined
    ? Option.none<Reservation>()
    : Option.some(yield* Schema.decodeUnknownEffect(WhatsAppSignupReservation)(raw));
});

const establishUser = Effect.fn(function* (
  reservation: Reservation,
  users: Pick<DurableObjectNamespace, "getByName">
) {
  const body = yield* Schema.encodeEffect(Schema.fromJsonString(WhatsAppSignupReservation))(
    reservation
  );

  const created = yield* Effect.tryPromise((signal) =>
    users
      .getByName(reservation.userId)
      .fetch(localWhatsAppSignupUrl, { method: "POST", body, signal })
  );

  if (!created.ok) return unavailable();
  const sql = yield* SqliteClient;

  const outcome = yield* sql.withTransaction(
    Effect.gen(function* () {
      const fenced = yield* sql`SELECT 1 FROM erasure_barriers WHERE user_id=${reservation.userId}`;

      if (fenced.length !== 0) return "refused" as const;

      const changed =
        yield* sql`UPDATE whatsapp_routes SET established=1 WHERE user_id=${reservation.userId} AND attempt_id=${reservation.exchange} AND established=0 RETURNING 1`;

      if (changed.length === 1) return "created" as const;

      const existing =
        yield* sql`SELECT 1 FROM whatsapp_routes WHERE user_id=${reservation.userId} AND attempt_id=${reservation.exchange} AND established=1`;

      return existing.length === 1 ? ("established" as const) : ("refused" as const);
    })
  );

  if (outcome === "refused") return conflict();

  return yield* welcomeOrRoute(reservation.userId, reservation.decisionMessage);
});

const ClaimedWelcome = Schema.Struct({ id: Schema.String });

export const welcomeOrRoute = Effect.fn(function* (userId: UserId, decisionMessage: string) {
  const sql = yield* SqliteClient;

  const [claimed] =
    yield* sql`UPDATE whatsapp_consent_exchanges SET welcome_claimed=1 WHERE user_id=${userId} AND decision='accepted' AND decision_message=${decisionMessage} AND welcome_claimed=0 RETURNING id`;

  const reply =
    claimed === undefined
      ? WhatsAppSignupReply.cases.Routed.make({ userId })
      : WhatsAppSignupReply.cases.Created.make({
          userId,
          exchange: (yield* Schema.decodeUnknownEffect(ClaimedWelcome)(claimed)).id,
        });

  return Response.json(yield* Schema.encodeEffect(WhatsAppSignupReply)(reply));
});

export const whatsappSignup = Effect.fn(
  function* (message: SignupMessage, users: Pick<DurableObjectNamespace, "getByName">) {
    const pending = yield* pendingReservation(message);

    if (Option.isSome(pending)) return yield* establishUser(pending.value, users);

    if (Predicate.isTagged(message.content, "ConsentChoice") && message.replyTo !== null) {
      const reservation = yield* reserveUser(message, message.replyTo);

      if (Option.isSome(reservation)) return yield* establishUser(reservation.value, users);
    }

    return yield* answerCaller(message);
  },
  Effect.catchTag("WhatsAppSignupConflict", () => Effect.succeed(conflict()))
);

export const recordSignupSend = Effect.fn(function* (request: Request) {
  const sent = yield* Schema.decodeUnknownEffect(WhatsAppSignupSent)(
    yield* Effect.tryPromise(() => request.json())
  );

  const sql = yield* SqliteClient;
  const now = yield* Clock.currentTimeMillis;

  const changed =
    sent.outbound === null
      ? yield* sql`UPDATE whatsapp_consent_sends SET rejected=1 WHERE inbound=${sent.inbound} AND exchange_id=${sent.exchange} AND outbound IS NULL RETURNING 1`
      : yield* sql`UPDATE whatsapp_consent_sends SET outbound=${sent.outbound},sent_at_ms=${now} WHERE inbound=${sent.inbound} AND exchange_id=${sent.exchange} AND outbound IS NULL AND rejected=0 RETURNING 1`;

  return changed.length === 1 ? noAction() : conflict();
});

export const recordWelcomeSend = Effect.fn(function* (request: Request) {
  const sent = yield* Schema.decodeUnknownEffect(WhatsAppWelcomeSent)(
    yield* Effect.tryPromise(() => request.json())
  );

  const sql = yield* SqliteClient;

  const changed =
    yield* sql`UPDATE whatsapp_consent_exchanges SET welcome_message=${sent.outbound} WHERE id=${sent.exchange} AND welcome_claimed=1 AND welcome_message IS NULL RETURNING 1`;

  return changed.length === 1 ? noAction() : conflict();
});
