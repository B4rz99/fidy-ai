import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Clock, Data, Effect, Option, Redacted, Result, Schema } from "effect";
import { PendingConsentExchangeId } from "../../../src/core/consent/contract";
import {
  UserId,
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
import { type ExternalEventNamespace, directoryName } from "../../directory/contract";
import { boundedJsonBody } from "../../http/operations";
import { attachWhatsAppIdentity, detachWhatsAppIdentity } from "../../identity/operations";
import { preserveStoreAlarm, withStoreCapacity } from "../../runtime/sqlite/operations";
import { findBoundWebSession, readBoundWebSessionProof } from "../../web-session/operations";
import { stageNotice } from "../../whatsapp/operations";
import {
  ConnectCodeRegistration,
  WhatsAppConnectionOffer,
  WhatsAppConnectionReservation,
  WhatsAppConnectionSetbackReport,
  WhatsAppConnectionSettlement,
  registerConnectCodeUrl,
  reserveConnectionUrl,
  restoreConnectionUrl,
  settleConnectionUrl,
} from "../contract";
import { connectCodeDigest, connectionLifetimeMs, sampleConnectCode } from "./connect-code";

type Directory = ExternalEventNamespace;

type ConnectionRequest = Readonly<{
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

const missingStatus = 404;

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

const issue = Effect.fn(function* (
  session: Session,
  { directory, storage }: Readonly<{ directory: Directory; storage: DurableObjectStorage }>
) {
  if (!session.fresh) return yield* new ConnectionStale();

  yield* repairWhatsAppConnectionSettlements(directory, storage);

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
  yield* preserveStoreAlarm(storage, expiresAt + connectionRetentionGraceMs);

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
  expires_at_ms: Schema.Int,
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
    yield* sql`SELECT exchange_id,expires_at_ms,portfolio,bsuid,endpoint,disclosure_json,disclosure_message,decision_message,decided_at_ms,decision_received_at_ms FROM whatsapp_connections WHERE user_id=${session.user} AND session_id=${session.id} AND exchange_id IS NOT NULL AND expires_at_ms>${now}`;

  return raw === undefined
    ? yield* refusal(session.user)
    : yield* Schema.decodeUnknownEffect(Pending)(raw);
});

const settlementRetryMs = 60_000;

const connectionRetentionGraceMs = 3_600_000;

const settle = Effect.fn(function* (
  directory: Directory,
  settlement: typeof WhatsAppConnectionSettlement.Type
) {
  const settled = yield* callDirectory(directory, {
    url: settleConnectionUrl,
    schema: WhatsAppConnectionSettlement,
    body: settlement,
  });

  if (settled.status === missingStatus) return "missing" as const;

  if (!settled.ok) return yield* new ConnectionUnavailable({ cause: settled.status });

  return "settled" as const;
});

const SettlementRow = Schema.Struct({
  user_id: UserId,
  protocol: Schema.Literals(["committed", "cancelled"]),
  exchange_id: PendingConsentExchangeId,
  expires_at_ms: Schema.Int,
});

type SettlementRow = typeof SettlementRow.Type;

const settlementFor = (row: SettlementRow): typeof WhatsAppConnectionSettlement.Type =>
  row.protocol === "committed"
    ? WhatsAppConnectionSettlement.cases.Committed.make({
        user: row.user_id,
        exchange: row.exchange_id,
      })
    : WhatsAppConnectionSettlement.cases.Cancelled.make({
        user: row.user_id,
        exchange: Option.some(row.exchange_id),
      });

const saveSettlement = Effect.fn(function* (row: SettlementRow) {
  const sql = yield* SqliteClient;

  yield* sql`INSERT INTO whatsapp_connection_settlements(user_id,protocol,exchange_id,expires_at_ms) VALUES(${row.user_id},${row.protocol},${row.exchange_id},${row.expires_at_ms}) ON CONFLICT(user_id) DO UPDATE SET protocol=excluded.protocol,exchange_id=excluded.exchange_id,expires_at_ms=excluded.expires_at_ms`;
});

const clearSettlement = Effect.fn(function* (user: UserId) {
  const sql = yield* SqliteClient;

  yield* sql`DELETE FROM whatsapp_connection_settlements WHERE user_id=${user}`;
});

const logDeferredSettlement = (cause: unknown): Effect.Effect<void> =>
  Effect.logWarning({
    component: "onboarding",
    operation: "settleConnection",
    outcome: "deferred",
    cause,
  });

const deferCancelledSettlement = Effect.fn(function* (input: {
  user: UserId;
  exchange: PendingConsentExchangeId;
  expiresAt: number;
  cause: unknown;
}) {
  yield* saveSettlement({
    user_id: input.user,
    protocol: "cancelled",
    exchange_id: input.exchange,
    expires_at_ms: input.expiresAt,
  }).pipe(withStoreCapacity("required"));
  yield* logDeferredSettlement(input.cause);
});

const cancelSettlement = Effect.fn(function* (input: {
  directory: Directory;
  user: UserId;
  exchange: PendingConsentExchangeId;
  expiresAt: number;
}) {
  const cancelled = yield* settle(
    input.directory,
    WhatsAppConnectionSettlement.cases.Cancelled.make({
      user: input.user,
      exchange: Option.some(input.exchange),
    })
  ).pipe(Effect.result);

  if (Result.isFailure(cancelled)) {
    yield* deferCancelledSettlement({
      user: input.user,
      exchange: input.exchange,
      expiresAt: input.expiresAt,
      cause: cancelled.failure,
    });
  }
});

const WhatsAppIdentityRow = Schema.Struct({
  portfolio: WhatsAppBusinessPortfolioId,
  bsuid: WhatsAppBusinessScopedUserId,
  endpoint: WhatsAppBusinessPhoneNumberId,
});

const repairCommittedRoute = Effect.fn(function* (
  directory: Directory,
  user: UserId,
  exchange: PendingConsentExchangeId
) {
  const sql = yield* SqliteClient;

  const [identity] = yield* Schema.decodeUnknownEffect(Schema.Array(WhatsAppIdentityRow))(
    yield* sql`SELECT whatsapp_portfolio_id AS portfolio,whatsapp_bsuid AS bsuid,whatsapp_endpoint AS endpoint FROM users WHERE id=${user} AND whatsapp_bsuid IS NOT NULL AND whatsapp_portfolio_id IS NOT NULL AND whatsapp_endpoint IS NOT NULL`
  );

  if (identity === undefined) return "detached" as const;

  const restored = yield* callDirectory(directory, {
    url: restoreConnectionUrl,
    schema: WhatsAppConnectionReservation,
    body: { user, exchange, caller: identity },
  }).pipe(
    Effect.catchTag("ConnectionUnavailable", (cause) =>
      Effect.logWarning({ component: "onboarding", operation: "repairCommittedRoute", cause }).pipe(
        Effect.as("deferred" as const)
      )
    )
  );

  if (restored === "deferred") return "deferred" as const;

  if (restored.ok) return "repaired" as const;

  if (restored.status !== refusedStatus) return "deferred" as const;

  if (!(yield* detachWhatsAppIdentity(user))) return "deferred" as const;

  return "detached" as const;
});

const repairSettlement = Effect.fn(function* (directory: Directory, row: SettlementRow) {
  const sql = yield* SqliteClient;

  const standing = yield* settle(directory, settlementFor(row)).pipe(
    Effect.catchTag("ConnectionUnavailable", (cause) =>
      Effect.logWarning({ component: "onboarding", operation: "settleConnection", cause }).pipe(
        Effect.as("deferred" as const)
      )
    )
  );

  if (standing === "deferred") return;

  if (standing === "missing" && row.protocol === "committed") {
    const repaired = yield* repairCommittedRoute(directory, row.user_id, row.exchange_id);

    yield* Effect.logWarning({
      component: "onboarding",
      operation: "settleConnection",
      outcome: repaired === "deferred" ? "missing" : repaired,
    });

    if (repaired === "deferred") return;
  }

  if (row.protocol === "cancelled") {
    yield* sql`DELETE FROM whatsapp_connections WHERE user_id=${row.user_id} AND exchange_id=${row.exchange_id}`;
  }

  yield* clearSettlement(row.user_id);
});

const releaseRefusedConnection = Effect.fn(function* (input: {
  directory: Directory;
  user: UserId;
  exchange: PendingConsentExchangeId;
  expiresAt: number;
}) {
  const sql = yield* SqliteClient;

  const cancelled = yield* settle(
    input.directory,
    WhatsAppConnectionSettlement.cases.Cancelled.make({
      user: input.user,
      exchange: Option.some(input.exchange),
    })
  ).pipe(Effect.result);

  const cleared = yield* settle(
    input.directory,
    WhatsAppConnectionSettlement.cases.Cancelled.make({
      user: input.user,
      exchange: Option.none(),
    })
  ).pipe(Effect.result);

  const deferred = Option.firstSomeOf([
    Result.isFailure(cancelled) ? Option.some(cancelled.failure) : Option.none(),
    Result.isFailure(cleared) ? Option.some(cleared.failure) : Option.none(),
  ]);

  if (Option.isSome(deferred)) {
    yield* deferCancelledSettlement({
      user: input.user,
      exchange: input.exchange,
      expiresAt: input.expiresAt,
      cause: deferred.value,
    });
  }

  yield* sql`DELETE FROM whatsapp_connections WHERE user_id=${input.user} AND exchange_id=${input.exchange}`;
});

const attachConnection = Effect.fn(function* (input: {
  directory: Directory;
  storage: DurableObjectStorage;
  user: UserId;
  pending: Pending;
}) {
  const sql = yield* SqliteClient;
  const { directory, storage, user, pending } = input;
  const exchange = pending.exchange_id;

  const cancelAfterFailure = Effect.gen(function* () {
    const [still] =
      yield* sql`SELECT 1 FROM whatsapp_connections WHERE user_id=${user} AND exchange_id=${exchange}`;

    if (still === undefined) return;

    yield* cancelSettlement({
      directory,
      user,
      exchange,
      expiresAt: pending.expires_at_ms,
    });
  });

  yield* sql
    .withTransaction(
      Effect.gen(function* () {
        yield* attach(user, pending, storage);
        yield* saveSettlement({
          user_id: user,
          protocol: "committed",
          exchange_id: exchange,
          expires_at_ms: pending.expires_at_ms,
        });
      })
    )
    .pipe(
      withStoreCapacity("growth"),
      Effect.tapError(() => cancelAfterFailure)
    );

  const committed = yield* settle(
    directory,
    WhatsAppConnectionSettlement.cases.Committed.make({ user, exchange })
  ).pipe(Effect.result);

  if (Result.isFailure(committed)) {
    yield* logDeferredSettlement(committed.failure);

    return;
  }

  if (committed.success === "missing") {
    const repaired = yield* repairCommittedRoute(directory, user, exchange);

    yield* Effect.logWarning({
      component: "onboarding",
      operation: "settleConnection",
      outcome: repaired === "deferred" ? "missing" : repaired,
    });

    if (repaired === "deferred") return;

    if (repaired === "detached") return yield* new ConnectionUnavailable({ cause: "missing" });
  }

  yield* clearSettlement(user).pipe(withStoreCapacity("required"));
});

export const repairWhatsAppConnectionSettlements = Effect.fn(function* (
  directory: Directory,
  storage: DurableObjectStorage
) {
  const sql = yield* SqliteClient;

  const rows = yield* Schema.decodeUnknownEffect(Schema.Array(SettlementRow))(
    yield* sql`SELECT user_id,protocol,exchange_id,expires_at_ms FROM whatsapp_connection_settlements ORDER BY expires_at_ms LIMIT 8`
  );

  if (rows.length === 0) return;

  yield* Effect.forEach(rows, (row) => repairSettlement(directory, row), {
    concurrency: 1,
    discard: true,
  });

  const [pending] = yield* sql`SELECT 1 FROM whatsapp_connection_settlements LIMIT 1`;

  if (pending !== undefined) {
    yield* preserveStoreAlarm(storage, (yield* Clock.currentTimeMillis) + settlementRetryMs);
  }
});

const ConnectedRouteRow = Schema.Struct({
  user_id: UserId,
  exchange_id: Schema.NullOr(PendingConsentExchangeId),
});

const repairConnectedRoute = Effect.fn(function* (
  directory: Directory,
  row: typeof ConnectedRouteRow.Type
) {
  if (row.exchange_id === null) return "settled" as const;

  const standing = yield* settle(
    directory,
    WhatsAppConnectionSettlement.cases.Committed.make({
      user: row.user_id,
      exchange: row.exchange_id,
    })
  ).pipe(
    Effect.catchTag("ConnectionUnavailable", (cause) =>
      Effect.logWarning({ component: "onboarding", operation: "repairConnectedRoute", cause }).pipe(
        Effect.as("deferred" as const)
      )
    )
  );

  if (standing !== "missing") return standing;

  const repaired = yield* repairCommittedRoute(directory, row.user_id, row.exchange_id);

  yield* Effect.logWarning({
    component: "onboarding",
    operation: "repairConnectedRoute",
    outcome: repaired === "deferred" ? "missing" : repaired,
  });

  return repaired;
});

export const repairWhatsAppConnectionRoutes = Effect.fn(function* (directory: Directory) {
  const sql = yield* SqliteClient;

  const rows = yield* Schema.decodeUnknownEffect(Schema.Array(ConnectedRouteRow))(
    yield* sql`SELECT id AS user_id,(SELECT c.id FROM consent_history c WHERE c.user_id=users.id AND c.record_type='whatsapp_grant' ORDER BY c.occurred_at_ms DESC,c.rowid DESC LIMIT 1) AS exchange_id FROM users WHERE whatsapp_bsuid IS NOT NULL AND whatsapp_portfolio_id IS NOT NULL AND whatsapp_endpoint IS NOT NULL AND NOT EXISTS(SELECT 1 FROM whatsapp_connection_settlements s WHERE s.user_id=users.id) LIMIT 8`
  );

  yield* Effect.forEach(rows, (row) => repairConnectedRoute(directory, row), {
    concurrency: 1,
    discard: true,
  });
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
    schema: WhatsAppConnectionReservation,
    body: {
      user,
      exchange,
      caller: { portfolio: pending.portfolio, bsuid: pending.bsuid, endpoint: pending.endpoint },
    },
  });

  if (reserved.status === refusedStatus) {
    yield* releaseRefusedConnection({
      directory,
      user,
      exchange,
      expiresAt: pending.expires_at_ms,
    });

    return yield* new ConnectionRefused({ status: "expired" });
  }

  if (!reserved.ok) return yield* new ConnectionUnavailable({ cause: reserved.status });

  yield* attachConnection({ directory, storage, user, pending });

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

  const cancelled = yield* settle(
    directory,
    WhatsAppConnectionSettlement.cases.Cancelled.make({
      user: session.user,
      exchange: released.exchange_id,
    })
  ).pipe(Effect.result);

  if (Result.isFailure(cancelled) && Option.isSome(released.exchange_id)) {
    yield* deferCancelledSettlement({
      user: session.user,
      exchange: released.exchange_id.value,
      expiresAt: now + connectionRetentionGraceMs,
      cause: cancelled.failure,
    });
  }
});

const decide = Effect.fn(function* (session: Session, input: ConnectionRequest) {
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
  function* (input: ConnectionRequest, endpoint: Endpoint) {
    const session = yield* findSession(input.request, input.owns);

    if (endpoint === "issue") {
      return yield* issue(session, { directory: input.directory, storage: input.storage });
    }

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

export const issueConnectCode = (input: ConnectionRequest): ReturnType<typeof serve> =>
  serve(input, "issue");

export const connectionStanding = (input: ConnectionRequest): ReturnType<typeof serve> =>
  serve(input, "standing");

export const decideConnection = (input: ConnectionRequest): ReturnType<typeof serve> =>
  serve(input, "decide");

const OfferedConnection = Schema.Array(Schema.Struct({ expires_at_ms: Schema.Int }));

export const offerWhatsAppConnection = Effect.fn(function* (
  request: Request,
  owns: (user: string) => boolean,
  storage: DurableObjectStorage
) {
  const offer = yield* Schema.decodeEffect(Schema.fromJsonString(WhatsAppConnectionOffer))(
    yield* Effect.tryPromise(() => request.text())
  );

  if (!owns(offer.user)) return new Response(null, { status: refusedStatus });
  const sql = yield* SqliteClient;
  const now = yield* Clock.currentTimeMillis;
  const { caller, consent } = offer;

  const offered = yield* Schema.decodeUnknownEffect(OfferedConnection)(
    yield* sql`UPDATE whatsapp_connections SET exchange_id=${consent.exchange},portfolio=${caller.portfolio},bsuid=${caller.bsuid},endpoint=${caller.endpoint},phone_suffix=${offer.phoneSuffix},disclosure_json=${consent.disclosure},disclosure_message=${consent.disclosureMessage},decision_message=${consent.decisionMessage},decided_at_ms=${consent.decidedAt},decision_received_at_ms=${consent.receivedAt} WHERE user_id=${offer.user} AND code_digest=${offer.code} AND expires_at_ms>${now} AND setback IS NULL AND (exchange_id IS NULL OR exchange_id=${consent.exchange}) AND NOT EXISTS(SELECT 1 FROM users WHERE id=${offer.user} AND whatsapp_bsuid IS NOT NULL) AND NOT EXISTS(SELECT 1 FROM erasure_requests) RETURNING expires_at_ms`.pipe(
      withStoreCapacity("growth")
    )
  );

  if (offered.length === 1 && offered[0] !== undefined) {
    yield* preserveStoreAlarm(storage, offered[0].expires_at_ms + connectionRetentionGraceMs);
  }

  return new Response(null, { status: offered.length === 1 ? recordedStatus : refusedStatus });
});

export const recordConnectionSetback = Effect.fn(function* (
  request: Request,
  owns: (user: string) => boolean
) {
  const reported = yield* Schema.decodeEffect(
    Schema.fromJsonString(WhatsAppConnectionSetbackReport)
  )(yield* Effect.tryPromise(() => request.text()));

  if (!owns(reported.user)) return new Response(null, { status: refusedStatus });
  const sql = yield* SqliteClient;

  yield* sql`UPDATE whatsapp_connections SET setback=${reported.setback} WHERE user_id=${reported.user} AND code_digest=${reported.code} AND exchange_id IS NULL`;

  return new Response(null, { status: recordedStatus });
});

const ConfirmingRow = Schema.Array(Schema.Struct({ phone_suffix: PhoneSuffix }));

export const expireWhatsAppConnections = Effect.fn(function* () {
  const sql = yield* SqliteClient;
  const now = yield* Clock.currentTimeMillis;

  yield* sql`DELETE FROM whatsapp_connections WHERE expires_at_ms<=${now - connectionRetentionGraceMs} AND NOT EXISTS(SELECT 1 FROM users WHERE id=whatsapp_connections.user_id AND whatsapp_bsuid IS NOT NULL)`.pipe(
    withStoreCapacity("required")
  );
});

const NextConnectionCleanup = Schema.Struct({ due: Schema.NullOr(Schema.Int) });

export const scheduleWhatsAppConnectionCleanup = Effect.fn(function* (
  storage: DurableObjectStorage
) {
  const sql = yield* SqliteClient;

  const [next] = yield* Schema.decodeUnknownEffect(Schema.Array(NextConnectionCleanup))(
    yield* sql`SELECT min(expires_at_ms) AS due FROM whatsapp_connections WHERE NOT EXISTS(SELECT 1 FROM users WHERE id=whatsapp_connections.user_id AND whatsapp_bsuid IS NOT NULL)`
  );

  if (next !== undefined && next.due !== null) {
    yield* preserveStoreAlarm(storage, next.due + connectionRetentionGraceMs);
  }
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
