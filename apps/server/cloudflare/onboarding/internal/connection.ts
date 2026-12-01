import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Clock, Data, Effect, Option, Redacted, Schema } from "effect";
import { PendingConsentExchangeId } from "../../../src/core/consent/contract";
import {
  UserId,
  WhatsAppBusinessPhoneNumberId,
  WhatsAppBusinessPortfolioId,
  WhatsAppBusinessScopedUserId,
} from "../../../src/core/identity/contract";
import { Notice } from "../../../src/core/notices/contract";
import { WhatsAppProviderMessageId } from "../../../src/core/provider-evidence/contract";
import {
  PhoneSuffix,
  WhatsAppConnectionDecided,
  WhatsAppConnectionDecision,
  WhatsAppConnectionIssued,
  WhatsAppConnectionRefused,
  WhatsAppConnectionStale,
  WhatsAppConnectionStanding,
  WhatsAppConnectionUnavailable,
  whatsappConnectionPaths,
} from "../../../src/shell/onboarding/contract";
import { proofPolicy } from "../../browser-login/contract";
import { noAuthority } from "../../canonical-admission/operations";
import { directoryName } from "../../directory/contract";
import { boundedJsonBody } from "../../http/operations";
import { withStoreCapacity } from "../../runtime/sqlite/operations";
import { readBoundWebSessionProof } from "../../web-session/operations";
import { stageNotice } from "../../whatsapp/operations";
import {
  ConnectCodeRegistration,
  ConnectionOffer,
  ConnectionReservation,
  ConnectionSettlement,
  registerConnectCodeUrl,
  reserveConnectionUrl,
  settleConnectionUrl,
} from "../contract";
import { connectCodeDigest, connectionLifetimeMs, sampleConnectCode } from "./connect-code";

type Directory = Pick<DurableObjectNamespace, "getByName">;

type Connection = Readonly<{
  request: Request;
  directory: Directory;
  owns: (user: string) => boolean;
  storage: DurableObjectStorage;
}>;

class ConnectionUnauthorized extends Data.TaggedError("ConnectionUnauthorized") {}

class ConnectionStale extends Data.TaggedError("ConnectionStale") {}

class ConnectionRefused extends Data.TaggedError("ConnectionRefused")<{
  readonly status: (typeof WhatsAppConnectionRefused.Type)["status"];
}> {}

class ConnectionUnavailable extends Data.TaggedError("ConnectionUnavailable")<{
  readonly cause: unknown;
}> {}

const noStore = { "cache-control": "no-store" };

const recordedStatus = 204;

const invalidStatus = 400;

const staleStatus = 403;

const unavailableStatus = 503;

const refusedStatus = 409;

const respond = <Body extends Schema.Top>(
  schema: Body,
  value: Body["Type"],
  status: number
): Effect.Effect<Response, Schema.SchemaError, Body["EncodingServices"]> =>
  Effect.map(Schema.encodeEffect(schema)(value), (body) =>
    Response.json(body, { status, headers: noStore })
  );

const okStatus = 200;

export const ownsWhatsAppConnectionPath = (path: string): boolean =>
  Object.values(whatsappConnectionPaths).some((owned) => owned === path);

const Session = Schema.Struct({
  id: Schema.String,
  user_id: UserId,
  fresh: Schema.Literals([0, 1]),
});

type Session = typeof Session.Type;

const findSession = Effect.fn(function* (request: Request, owns: (user: string) => boolean) {
  const proof = yield* Effect.tryPromise(() => readBoundWebSessionProof(request));

  if (Option.isNone(proof)) return yield* new ConnectionUnauthorized();
  const sql = yield* SqliteClient;
  const now = yield* Clock.currentTimeMillis;

  const [raw] =
    yield* sql`SELECT s.id,s.user_id,s.fresh_until_ms>${now} AS fresh FROM web_sessions s JOIN users u ON u.id=s.user_id AND u.lifetime_registered=1 WHERE s.id=${proof.value.binding} AND s.token_digest=${proof.value.digest} AND s.revoked_at_ms IS NULL AND s.idle_expires_at_ms>${now} AND s.hard_expires_at_ms>${now} AND NOT EXISTS(SELECT 1 FROM erasure_requests)`;

  if (raw === undefined) return yield* new ConnectionUnauthorized();
  const session = yield* Schema.decodeUnknownEffect(Session)(raw);

  return owns(session.user_id) ? session : yield* new ConnectionUnauthorized();
});

const callDirectory = Effect.fn(function* <Body extends Schema.Top>(
  directory: Directory,
  call: Readonly<{ url: string; schema: Body; body: Body["Type"] }>
) {
  const body = yield* Schema.encodeEffect(Schema.fromJsonString(call.schema))(call.body);

  return yield* Effect.tryPromise({
    try: (signal) =>
      directory.getByName(directoryName).fetch(call.url, { method: "POST", body, signal }),
    catch: (cause) => new ConnectionUnavailable({ cause }),
  });
});

const Connected = Schema.Struct({ connected: Schema.Literals([0, 1]) });

const isConnected = Effect.fn(function* (user: UserId) {
  const sql = yield* SqliteClient;

  const [raw] =
    yield* sql`SELECT whatsapp_bsuid IS NOT NULL AS connected FROM users WHERE id=${user}`;

  return (yield* Schema.decodeUnknownEffect(Connected)(raw)).connected === 1;
});

const issue = Effect.fn(function* (session: Session, directory: Directory) {
  if (session.fresh === 0) return yield* new ConnectionStale();

  if (yield* isConnected(session.user_id)) {
    return yield* new ConnectionRefused({ status: "connected" });
  }

  const now = yield* Clock.currentTimeMillis;
  const code = sampleConnectCode();
  const digest = yield* connectCodeDigest(code);
  const expiresAt = now + connectionLifetimeMs;

  const registered = yield* callDirectory(directory, {
    url: registerConnectCodeUrl,
    schema: ConnectCodeRegistration,
    body: { user: session.user_id, code: digest, expiresAt },
  });

  if (registered.status === refusedStatus) {
    return yield* new ConnectionRefused({ status: "connected" });
  }

  if (!registered.ok) return yield* new ConnectionUnavailable({ cause: registered.status });
  const sql = yield* SqliteClient;

  yield* sql`INSERT INTO whatsapp_connections(user_id,session_id,code_digest,expires_at_ms) VALUES(${session.user_id},${session.id},${digest},${expiresAt}) ON CONFLICT(user_id) DO UPDATE SET session_id=excluded.session_id,code_digest=excluded.code_digest,expires_at_ms=excluded.expires_at_ms,exchange_id=NULL,portfolio=NULL,bsuid=NULL,endpoint=NULL,phone_suffix=NULL,disclosure_json=NULL,disclosure_message=NULL,decision_message=NULL,decided_at_ms=NULL,decision_received_at_ms=NULL`.pipe(
    withStoreCapacity("growth")
  );

  return yield* respond(
    WhatsAppConnectionIssued,
    { code: Redacted.make(code), expiresAt },
    okStatus
  );
});

const StandingRow = Schema.Struct({
  connected: Schema.Literals([0, 1]),
  session_id: Schema.OptionFromNullOr(Schema.String),
  expires_at_ms: Schema.OptionFromNullOr(Schema.Int),
  offered: Schema.Literals([0, 1]),
  phone_suffix: Schema.OptionFromNullOr(PhoneSuffix),
});

const standingOf = (
  row: typeof StandingRow.Type,
  session: Session,
  now: number
): WhatsAppConnectionStanding => {
  if (row.connected === 1) return { status: "connected" };

  const live = Option.filter(
    row.expires_at_ms,
    (expiresAt) => expiresAt > now && Option.getOrNull(row.session_id) === session.id
  );

  if (Option.isNone(live)) return { status: "expired" };

  return row.offered === 1
    ? { status: "confirming", phoneSuffix: row.phone_suffix }
    : { status: "waiting", expiresAt: live.value };
};

const standing = Effect.fn(function* (session: Session) {
  const sql = yield* SqliteClient;
  const now = yield* Clock.currentTimeMillis;

  const [raw] =
    yield* sql`SELECT u.whatsapp_bsuid IS NOT NULL AS connected,c.session_id,c.expires_at_ms,c.exchange_id IS NOT NULL AS offered,c.phone_suffix FROM users u LEFT JOIN whatsapp_connections c ON c.user_id=u.id WHERE u.id=${session.user_id}`;

  const row = yield* Schema.decodeUnknownEffect(StandingRow)(raw);

  return yield* respond(WhatsAppConnectionStanding, standingOf(row, session, now), okStatus);
});

const Pending = Schema.Struct({
  exchange_id: PendingConsentExchangeId,
  portfolio: WhatsAppBusinessPortfolioId,
  bsuid: WhatsAppBusinessScopedUserId,
  endpoint: WhatsAppBusinessPhoneNumberId,
  disclosure_json: Schema.String,
  disclosure_message: WhatsAppProviderMessageId,
  decision_message: WhatsAppProviderMessageId,
  decided_at_ms: Schema.Int,
  decision_received_at_ms: Schema.Int,
});

type Pending = typeof Pending.Type;

const findPending = Effect.fn(function* (session: Session) {
  const sql = yield* SqliteClient;
  const now = yield* Clock.currentTimeMillis;

  const [raw] =
    yield* sql`SELECT exchange_id,portfolio,bsuid,endpoint,disclosure_json,disclosure_message,decision_message,decided_at_ms,decision_received_at_ms FROM whatsapp_connections WHERE user_id=${session.user_id} AND session_id=${session.id} AND exchange_id IS NOT NULL AND expires_at_ms>${now}`;

  if (raw !== undefined) return yield* Schema.decodeUnknownEffect(Pending)(raw);

  return yield* new ConnectionRefused({
    status: (yield* isConnected(session.user_id)) ? "connected" : "expired",
  });
});

const forgetConnection = Effect.fn(function* (user: UserId) {
  const sql = yield* SqliteClient;
  yield* sql`DELETE FROM whatsapp_connections WHERE user_id=${user}`;
});

const settle = Effect.fn(function* (
  directory: Directory,
  settlement: typeof ConnectionSettlement.Type
) {
  const settled = yield* callDirectory(directory, {
    url: settleConnectionUrl,
    schema: ConnectionSettlement,
    body: settlement,
  });

  if (!settled.ok) return yield* new ConnectionUnavailable({ cause: settled.status });
});

const requireWrite = (rows: ReadonlyArray<unknown>): Effect.Effect<void, ConnectionUnavailable> =>
  rows.length === 1 ? Effect.void : Effect.fail(new ConnectionUnavailable({ cause: "refused" }));

const attach = Effect.fn(function* (user: UserId, pending: Pending, storage: DurableObjectStorage) {
  const sql = yield* SqliteClient;

  yield* requireWrite(
    yield* sql`UPDATE users SET whatsapp_portfolio_id=${pending.portfolio},whatsapp_bsuid=${pending.bsuid},whatsapp_endpoint=${pending.endpoint},whatsapp_verified_at_ms=${pending.decision_received_at_ms} WHERE id=${user} AND whatsapp_bsuid IS NULL AND NOT EXISTS(SELECT 1 FROM erasure_requests) RETURNING 1`
  );
  yield* requireWrite(
    yield* sql`INSERT INTO consent_history(id,user_id,record_type,occurred_at_ms,disclosure_json,disclosure_message_id,decision_message_id,decision_received_at_ms) VALUES(${pending.exchange_id},${user},'whatsapp_grant',${pending.decided_at_ms},${pending.disclosure_json},${pending.disclosure_message},${pending.decision_message},${pending.decision_received_at_ms}) RETURNING 1`
  );
  yield* stageNotice(user, Notice.cases.WhatsAppConnected.make({}), storage);
  yield* forgetConnection(user);
});

const confirm = Effect.fn(function* (
  session: Session,
  { directory, storage }: Readonly<{ directory: Directory; storage: DurableObjectStorage }>
) {
  const pending = yield* findPending(session);
  const user = session.user_id;
  const exchange = pending.exchange_id;

  const reserved = yield* callDirectory(directory, {
    url: reserveConnectionUrl,
    schema: ConnectionReservation,
    body: {
      user,
      exchange,
      caller: { portfolio: pending.portfolio, bsuid: pending.bsuid, endpoint: pending.endpoint },
    },
  });

  if (reserved.status === refusedStatus) {
    yield* forgetConnection(user);

    return yield* new ConnectionRefused({ status: "expired" });
  }

  if (!reserved.ok) return yield* new ConnectionUnavailable({ cause: reserved.status });
  const sql = yield* SqliteClient;

  yield* sql.withTransaction(attach(user, pending, storage)).pipe(
    withStoreCapacity("growth"),
    Effect.tapError(() => settle(directory, { user, exchange, decision: "cancelled" }))
  );

  yield* settle(directory, { user, exchange, decision: "committed" }).pipe(
    Effect.catchTag("ConnectionUnavailable", (cause) =>
      Effect.logWarning({ component: "onboarding", operation: "settleConnection", cause })
    )
  );

  return yield* respond(WhatsAppConnectionDecided, { status: "connected" }, okStatus);
});

const reject = Effect.fn(function* (session: Session, directory: Directory) {
  const pending = yield* findPending(session);
  const user = session.user_id;

  yield* settle(directory, { user, exchange: pending.exchange_id, decision: "cancelled" });
  yield* forgetConnection(user);

  return yield* respond(WhatsAppConnectionDecided, { status: "cancelled" }, okStatus);
});

const decide = Effect.fn(function* (session: Session, input: Connection) {
  const decision = yield* boundedJsonBody({
    request: input.request,
    policy: proofPolicy,
    schema: WhatsAppConnectionDecision,
  });

  if (Option.isNone(decision)) return new Response(null, { status: invalidStatus });

  return decision.value.decision === "confirm"
    ? yield* confirm(session, input)
    : yield* reject(session, input.directory);
});

const unavailable = (): Effect.Effect<Response, Schema.SchemaError> =>
  respond(WhatsAppConnectionUnavailable, { status: "unavailable" }, unavailableStatus);

export const connectLocalWhatsApp = Effect.fn(
  function* (input: Connection) {
    const session = yield* findSession(input.request, input.owns);
    const path = new URL(input.request.url).pathname;

    if (path === whatsappConnectionPaths.issue) return yield* issue(session, input.directory);

    if (path === whatsappConnectionPaths.standing) return yield* standing(session);

    return yield* decide(session, input);
  },
  Effect.catchTags({
    ConnectionUnauthorized: () => Effect.succeed(noAuthority()),
    ConnectionStale: () => respond(WhatsAppConnectionStale, { status: "stale" }, staleStatus),
    ConnectionRefused: ({ status }) =>
      respond(WhatsAppConnectionRefused, { status }, refusedStatus),
  }),
  Effect.tapCause(Effect.logDebug),
  Effect.catchCause(() => unavailable().pipe(Effect.orDie))
);

export const offerWhatsAppConnection = Effect.fn(function* (
  request: Request,
  owns: (user: string) => boolean
) {
  const offer = yield* Schema.decodeEffect(Schema.fromJsonString(ConnectionOffer))(
    yield* Effect.tryPromise(() => request.text())
  );

  if (!owns(offer.user)) return new Response(null, { status: refusedStatus });
  const sql = yield* SqliteClient;
  const now = yield* Clock.currentTimeMillis;
  const { caller, consent } = offer;

  const offered =
    yield* sql`UPDATE whatsapp_connections SET exchange_id=${consent.exchange},portfolio=${caller.portfolio},bsuid=${caller.bsuid},endpoint=${caller.endpoint},phone_suffix=${Option.getOrNull(offer.phoneSuffix)},disclosure_json=${consent.disclosure},disclosure_message=${consent.disclosureMessage},decision_message=${consent.decisionMessage},decided_at_ms=${consent.decidedAt},decision_received_at_ms=${consent.receivedAt} WHERE user_id=${offer.user} AND code_digest=${offer.code} AND expires_at_ms>${now} AND (exchange_id IS NULL OR exchange_id=${consent.exchange}) AND NOT EXISTS(SELECT 1 FROM users WHERE id=${offer.user} AND whatsapp_bsuid IS NOT NULL) AND NOT EXISTS(SELECT 1 FROM erasure_requests) RETURNING 1`.pipe(
      withStoreCapacity("growth")
    );

  return new Response(null, { status: offered.length === 1 ? recordedStatus : refusedStatus });
});

const Standing = Schema.Struct({ connected: Schema.Literals([0, 1]) });

export const readWhatsAppStanding = Effect.fn(function* (user: UserId) {
  const sql = yield* SqliteClient;

  const [raw] =
    yield* sql`SELECT whatsapp_bsuid IS NOT NULL AS connected FROM users WHERE id=${user}`;

  return (yield* Schema.decodeUnknownEffect(Standing)(raw)).connected === 1
    ? ("connected" as const)
    : ("missing" as const);
});
