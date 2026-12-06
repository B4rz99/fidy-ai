import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Clock, Data, Effect, Option, Redacted, Schema } from "effect";
import { PendingConsentExchangeId } from "../../../src/core/consent/contract";
import {
  type UserId,
  WhatsAppBusinessPhoneNumberId,
  WhatsAppBusinessPortfolioId,
  WhatsAppBusinessScopedUserId,
} from "../../../src/core/identity/contract";
import { Notice } from "../../../src/core/notices/contract";
import { WhatsAppProviderMessageId } from "../../../src/core/provider-evidence/contract";
import type { WebSessionId } from "../../../src/core/web-session/contract";
import { recordWhatsAppGrant } from "../../../src/shell/consent/operations";
import {
  PhoneSuffix,
  WhatsAppConnectionDecided,
  WhatsAppConnectionDecision,
  WhatsAppConnectionInvalid,
  WhatsAppConnectionIssued,
  WhatsAppConnectionRefused,
  WhatsAppConnectionSetback,
  WhatsAppConnectionStale,
  WhatsAppConnectionStanding,
  WhatsAppConnectionUnavailable,
  type WhatsAppStanding,
  whatsappConnectionPaths,
} from "../../../src/shell/onboarding/contract";
import { proofPolicy } from "../../browser-login/contract";
import { noAuthority } from "../../canonical-admission/operations";
import { directoryName } from "../../directory/contract";
import { boundedJsonBody } from "../../http/operations";
import { attachWhatsAppIdentity } from "../../identity/operations";
import { withStoreCapacity } from "../../runtime/sqlite/operations";
import { findBoundWebSession, readBoundWebSessionProof } from "../../web-session/operations";
import { stageNotice } from "../../whatsapp/operations";
import {
  ConnectCodeRegistration,
  ConnectionOffer,
  ConnectionReservation,
  ConnectionSetback,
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

type Session = Readonly<{ id: WebSessionId; user: UserId; fresh: boolean }>;

class ConnectionUnauthorized extends Data.TaggedError("ConnectionUnauthorized") {}

class ConnectionStale extends Data.TaggedError("ConnectionStale") {}

class ConnectionInvalid extends Data.TaggedError("ConnectionInvalid") {}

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

const okStatus = 200;

const respond = <Body extends Schema.Top>(
  schema: Body,
  value: Body["Type"],
  status: number
): Effect.Effect<Response, Schema.SchemaError, Body["EncodingServices"]> =>
  Effect.map(Schema.encodeEffect(schema)(value), (body) =>
    Response.json(body, { status, headers: noStore })
  );

export const ownsWhatsAppConnectionPath = (path: string): boolean =>
  Object.values(whatsappConnectionPaths).some((owned) => owned === path);

const findSession = Effect.fn(function* (request: Request, owns: (user: string) => boolean) {
  const proof = yield* Effect.tryPromise(() => readBoundWebSessionProof(request));

  if (Option.isNone(proof)) return yield* new ConnectionUnauthorized();
  const session = yield* findBoundWebSession(proof.value);

  if (Option.isNone(session) || !owns(session.value.user)) {
    return yield* new ConnectionUnauthorized();
  }

  return session.value satisfies Session;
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

const Connected = Schema.Tuple([Schema.Struct({ connected: Schema.Literals([0, 1]) })]);

const isConnected = Effect.fn(function* (user: UserId) {
  const sql = yield* SqliteClient;

  const [row] = yield* Schema.decodeUnknownEffect(Connected)(
    yield* sql`SELECT whatsapp_bsuid IS NOT NULL AS connected FROM users WHERE id=${user}`
  );

  return row.connected === 1;
});

const issue = Effect.fn(function* (session: Session, directory: Directory) {
  if (!session.fresh) return yield* new ConnectionStale();

  if (yield* isConnected(session.user)) {
    return yield* new ConnectionRefused({ status: "connected" });
  }

  const now = yield* Clock.currentTimeMillis;
  const code = sampleConnectCode();
  const digest = yield* connectCodeDigest(code);
  const expiresAt = now + connectionLifetimeMs;

  const registered = yield* callDirectory(directory, {
    url: registerConnectCodeUrl,
    schema: ConnectCodeRegistration,
    body: { user: session.user, code: digest, expiresAt },
  });

  if (registered.status === refusedStatus) {
    return yield* new ConnectionRefused({ status: "connected" });
  }

  if (!registered.ok) return yield* new ConnectionUnavailable({ cause: registered.status });
  const sql = yield* SqliteClient;

  yield* sql`INSERT INTO whatsapp_connections(user_id,session_id,code_digest,expires_at_ms) VALUES(${session.user},${session.id},${digest},${expiresAt}) ON CONFLICT(user_id) DO UPDATE SET session_id=excluded.session_id,code_digest=excluded.code_digest,expires_at_ms=excluded.expires_at_ms,setback=NULL,exchange_id=NULL,portfolio=NULL,bsuid=NULL,endpoint=NULL,phone_suffix=NULL,disclosure_json=NULL,disclosure_message=NULL,decision_message=NULL,decided_at_ms=NULL,decision_received_at_ms=NULL`.pipe(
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
  setback: Schema.OptionFromNullOr(WhatsAppConnectionSetback),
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

  if (Option.isSome(row.setback)) return { status: row.setback.value };

  return Option.match(row.phone_suffix, {
    onNone: (): WhatsAppConnectionStanding => ({ status: "waiting", expiresAt: live.value }),
    onSome: (phoneSuffix): WhatsAppConnectionStanding => ({ status: "confirming", phoneSuffix }),
  });
};

const readStanding = Effect.fn(function* (session: Session) {
  const sql = yield* SqliteClient;
  const now = yield* Clock.currentTimeMillis;

  const [raw] =
    yield* sql`SELECT u.whatsapp_bsuid IS NOT NULL AS connected,c.session_id,c.expires_at_ms,c.setback,c.phone_suffix FROM users u LEFT JOIN whatsapp_connections c ON c.user_id=u.id WHERE u.id=${session.user}`;

  return standingOf(yield* Schema.decodeUnknownEffect(StandingRow)(raw), session, now);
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

const refusal = Effect.fn(function* (user: UserId) {
  return yield* new ConnectionRefused({
    status: (yield* isConnected(user)) ? "connected" : "expired",
  });
});

const findPending = Effect.fn(function* (session: Session) {
  const sql = yield* SqliteClient;
  const now = yield* Clock.currentTimeMillis;

  const [raw] =
    yield* sql`SELECT exchange_id,portfolio,bsuid,endpoint,disclosure_json,disclosure_message,decision_message,decided_at_ms,decision_received_at_ms FROM whatsapp_connections WHERE user_id=${session.user} AND session_id=${session.id} AND exchange_id IS NOT NULL AND expires_at_ms>${now}`;

  return raw === undefined
    ? yield* refusal(session.user)
    : yield* Schema.decodeUnknownEffect(Pending)(raw);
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

const requireWrite = (written: boolean): Effect.Effect<void, ConnectionUnavailable> =>
  written ? Effect.void : Effect.fail(new ConnectionUnavailable({ cause: "refused" }));

const attach = Effect.fn(function* (user: UserId, pending: Pending, storage: DurableObjectStorage) {
  const sql = yield* SqliteClient;

  const claimed =
    yield* sql`DELETE FROM whatsapp_connections WHERE user_id=${user} AND exchange_id=${pending.exchange_id} RETURNING 1`;

  if (claimed.length !== 1) return yield* new ConnectionRefused({ status: "expired" });

  yield* requireWrite(
    yield* attachWhatsAppIdentity(user, {
      portfolio: pending.portfolio,
      bsuid: pending.bsuid,
      endpoint: pending.endpoint,
      verifiedAt: pending.decision_received_at_ms,
    })
  );

  const grant = recordWhatsAppGrant({
    record: "whatsapp_grant",
    user,
    exchange: pending.exchange_id,
    disclosure: pending.disclosure_json,
    disclosureMessage: pending.disclosure_message,
    decisionMessage: pending.decision_message,
    decidedAt: pending.decided_at_ms,
    receivedAt: pending.decision_received_at_ms,
  });

  yield* requireWrite((yield* sql.unsafe(grant.sql, grant.params)).length === 1);
  yield* stageNotice(user, Notice.cases.WhatsAppConnected.make({}), storage);
});

const confirm = Effect.fn(function* (
  session: Session,
  { directory, storage }: Readonly<{ directory: Directory; storage: DurableObjectStorage }>
) {
  const pending = yield* findPending(session);
  const { user } = session;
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

  const sql = yield* SqliteClient;

  if (reserved.status === refusedStatus) {
    yield* sql`DELETE FROM whatsapp_connections WHERE user_id=${user} AND exchange_id=${exchange}`;

    return yield* new ConnectionRefused({ status: "expired" });
  }

  if (!reserved.ok) return yield* new ConnectionUnavailable({ cause: reserved.status });

  yield* sql.withTransaction(attach(user, pending, storage)).pipe(
    withStoreCapacity("growth"),
    Effect.tapError(() =>
      settle(
        directory,
        ConnectionSettlement.cases.Cancelled.make({ user, exchange: Option.some(exchange) })
      )
    )
  );

  yield* settle(directory, ConnectionSettlement.cases.Committed.make({ user, exchange })).pipe(
    Effect.catchTag("ConnectionUnavailable", (cause) =>
      Effect.logWarning({ component: "onboarding", operation: "settleConnection", cause })
    )
  );

  return yield* respond(WhatsAppConnectionDecided, { status: "connected" }, okStatus);
});

const Released = Schema.Array(
  Schema.Struct({ exchange_id: Schema.OptionFromNullOr(PendingConsentExchangeId) })
);

const release = Effect.fn(function* (
  session: Session,
  { directory, offered }: Readonly<{ directory: Directory; offered: boolean }>
) {
  const sql = yield* SqliteClient;
  const now = yield* Clock.currentTimeMillis;

  const [released] = yield* Schema.decodeUnknownEffect(Released)(
    yield* sql`DELETE FROM whatsapp_connections WHERE user_id=${session.user} AND session_id=${session.id} AND (exchange_id IS NOT NULL)=${offered ? 1 : 0} AND expires_at_ms>${now} RETURNING exchange_id`
  );

  if (released === undefined) return yield* refusal(session.user);

  yield* settle(
    directory,
    ConnectionSettlement.cases.Cancelled.make({
      user: session.user,
      exchange: released.exchange_id,
    })
  );
});

const decide = Effect.fn(function* (session: Session, input: Connection) {
  const decision = yield* boundedJsonBody({
    request: input.request,
    policy: proofPolicy,
    schema: WhatsAppConnectionDecision,
  });

  if (Option.isNone(decision)) return yield* new ConnectionInvalid();

  if (decision.value.decision === "confirm") return yield* confirm(session, input);

  const offered = decision.value.decision === "reject";
  yield* release(session, { directory: input.directory, offered });

  return yield* respond(
    WhatsAppConnectionDecided,
    { status: offered ? "cancelled" : "withdrawn" },
    okStatus
  );
});

const unavailable = (): Effect.Effect<Response, Schema.SchemaError> =>
  respond(WhatsAppConnectionUnavailable, { status: "unavailable" }, unavailableStatus);

type Endpoint = "issue" | "standing" | "decide";

const serve = Effect.fn(
  function* (input: Connection, endpoint: Endpoint) {
    const session = yield* findSession(input.request, input.owns);

    if (endpoint === "issue") return yield* issue(session, input.directory);

    if (endpoint === "decide") return yield* decide(session, input);

    return yield* respond(WhatsAppConnectionStanding, yield* readStanding(session), okStatus);
  },
  Effect.catchTags({
    ConnectionUnauthorized: () => Effect.succeed(noAuthority()),
    ConnectionStale: () => respond(WhatsAppConnectionStale, { status: "stale" }, staleStatus),
    ConnectionInvalid: () =>
      respond(WhatsAppConnectionInvalid, { status: "invalid" }, invalidStatus),
    ConnectionRefused: ({ status }) =>
      respond(WhatsAppConnectionRefused, { status }, refusedStatus),
  }),
  Effect.tapCause(Effect.logDebug),
  Effect.catchCause(() => unavailable().pipe(Effect.orDie))
);

export const issueConnectCode = (input: Connection): ReturnType<typeof serve> =>
  serve(input, "issue");

export const connectionStanding = (input: Connection): ReturnType<typeof serve> =>
  serve(input, "standing");

export const decideConnection = (input: Connection): ReturnType<typeof serve> =>
  serve(input, "decide");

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
    yield* sql`UPDATE whatsapp_connections SET exchange_id=${consent.exchange},portfolio=${caller.portfolio},bsuid=${caller.bsuid},endpoint=${caller.endpoint},phone_suffix=${offer.phoneSuffix},disclosure_json=${consent.disclosure},disclosure_message=${consent.disclosureMessage},decision_message=${consent.decisionMessage},decided_at_ms=${consent.decidedAt},decision_received_at_ms=${consent.receivedAt} WHERE user_id=${offer.user} AND code_digest=${offer.code} AND expires_at_ms>${now} AND setback IS NULL AND (exchange_id IS NULL OR exchange_id=${consent.exchange}) AND NOT EXISTS(SELECT 1 FROM users WHERE id=${offer.user} AND whatsapp_bsuid IS NOT NULL) AND NOT EXISTS(SELECT 1 FROM erasure_requests) RETURNING 1`.pipe(
      withStoreCapacity("growth")
    );

  return new Response(null, { status: offered.length === 1 ? recordedStatus : refusedStatus });
});

export const recordConnectionSetback = Effect.fn(function* (
  request: Request,
  owns: (user: string) => boolean
) {
  const reported = yield* Schema.decodeEffect(Schema.fromJsonString(ConnectionSetback))(
    yield* Effect.tryPromise(() => request.text())
  );

  if (!owns(reported.user)) return new Response(null, { status: refusedStatus });
  const sql = yield* SqliteClient;

  yield* sql`UPDATE whatsapp_connections SET setback=${reported.setback} WHERE user_id=${reported.user} AND code_digest=${reported.code} AND exchange_id IS NULL`;

  return new Response(null, { status: recordedStatus });
});

const ConfirmingRow = Schema.Array(Schema.Struct({ phone_suffix: PhoneSuffix }));

const connectionRetentionGraceMs = 3_600_000;

export const expireWhatsAppConnections = Effect.fn(function* () {
  const sql = yield* SqliteClient;
  const now = yield* Clock.currentTimeMillis;

  yield* sql`DELETE FROM whatsapp_connections WHERE expires_at_ms<=${now - connectionRetentionGraceMs} AND NOT EXISTS(SELECT 1 FROM users WHERE id=whatsapp_connections.user_id AND whatsapp_bsuid IS NOT NULL)`.pipe(
    withStoreCapacity("required")
  );
});

export const getWhatsAppStanding = Effect.fn(function* (user: UserId, session: WebSessionId) {
  if (yield* isConnected(user)) return { status: "connected" } satisfies WhatsAppStanding;
  const sql = yield* SqliteClient;
  const now = yield* Clock.currentTimeMillis;

  const [confirming] = yield* Schema.decodeUnknownEffect(ConfirmingRow)(
    yield* sql`SELECT phone_suffix FROM whatsapp_connections WHERE user_id=${user} AND session_id=${session} AND exchange_id IS NOT NULL AND setback IS NULL AND expires_at_ms>${now}`
  );

  return confirming === undefined
    ? ({ status: "missing" } satisfies WhatsAppStanding)
    : ({ status: "confirming", phoneSuffix: confirming.phone_suffix } satisfies WhatsAppStanding);
});
