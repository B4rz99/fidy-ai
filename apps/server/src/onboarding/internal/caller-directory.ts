import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Clock, Duration, Effect, Option, Predicate, Result, Schema } from "effect";
import { dayMs, hourMs } from "~/kernel/time.pure";
import {
  ConsentInboundContent,
  DisclosureRevision,
  DisclosureSnapshot,
  PendingConsentExchangeId,
  Sha256Digest,
} from "~/consent/model.pure";
import {
  decideConsentReply,
  followsDisclosure,
  pendingConsentLifetime,
} from "~/consent/decisions.pure";
import { UserId, WhatsAppBusinessPhoneNumberId } from "~/identity/model.pure";
import {
  CallerContent,
  type CallerMessage,
  type CallerRefusal,
  CallerState,
  CallerStep,
  ConnectCodeLookup,
  type ConnectionRef,
  ExchangePurpose,
} from "~/onboarding/model.pure";
import { decideCaller } from "~/onboarding/decisions.pure";
import { WhatsAppProviderMessageId } from "~/provider-evidence/model.pure";
import {
  ChannelCallerCheck,
  localCallerUrl,
  reservedAttempt,
  routedAttempt,
} from "~/directory/directory-contract";
import {
  chargeBootstrapWindows,
  commitWhatsAppRoute,
  confirmWhatsAppRoute,
  establishWhatsAppRoute,
  findWhatsAppRoute,
  findWhatsAppRouteForAttempt,
  holdsWhatsAppRoute,
  releaseCommittedWhatsAppRoute,
  releaseWhatsAppRoute,
  reserveWhatsAppRoute,
} from "~/directory/directory";
import { withStoreCapacity } from "~/runtime/sqlite/sqlite";
import { newId } from "~/secret-material/secret-material";
import {
  type WhatsAppConnectCode,
  type WhatsAppConnectionSetback,
  findConnectCode,
} from "~/onboarding/declarations";
import { connectCodeDigest } from "./connect-code";
import {
  type CallerAdmissionServices,
  CallerAnswer,
  type CallerInbound,
  CallerInboundContent,
  type CallerOutcome,
  type CallerReplyKind,
  CallerReplySent,
  CallerUnavailable,
  SignupReservation,
  WhatsAppConnectionOffer,
  WhatsAppConnectionSetbackReport,
  localConnectionOfferUrl,
  localConnectionSetbackUrl,
  localSignupUrl,
} from "~/onboarding/onboarding-contract";
import { whatsappConnectDisclosure, whatsappSignupDisclosure } from "~/consent/operations";

type Users = Pick<DurableObjectNamespace, "getByName">;

type Admission = CallerAdmissionServices;

const contain = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, CallerUnavailable, R> =>
  Effect.mapError(effect, (cause) => new CallerUnavailable({ cause }));

const refusedStatus = 409;

const unattachedStatus = 401;

const exchangeLifetimeMs = Duration.toMillis(pendingConsentLifetime);

const recordedStatus = 204;

const ReplyContent = ConsentInboundContent.pipe(Schema.toTaggedUnion("_tag"));

const answer = (value: CallerAnswer): Effect.Effect<Response, Schema.SchemaError> =>
  Effect.map(Schema.encodeEffect(CallerAnswer)(value), (body) => Response.json(body));

const answered = (outcome: CallerOutcome): Effect.Effect<Response, Schema.SchemaError> =>
  answer(CallerAnswer.cases.Answered.make({ outcome }));

const routed = (user: UserId): Effect.Effect<Response, Schema.SchemaError> =>
  answer(CallerAnswer.cases.Routed.make({ user }));

const callerScope = (inbound: CallerInbound): string =>
  "wa:" + inbound.caller.portfolio.length + ":" + inbound.caller.portfolio + inbound.caller.bsuid;

const Replayed = Schema.Struct({ rejected: Schema.Literals([0, 1]) });

const findReplay = Effect.fn(function* (inbound: CallerInbound) {
  const sql = yield* SqliteClient;

  const [replay] =
    yield* sql`SELECT rejected FROM whatsapp_consent_sends WHERE inbound=${inbound.message} UNION ALL SELECT 0 FROM whatsapp_consent_exchanges WHERE decision_message=${inbound.message} LIMIT 1`;

  if (replay === undefined) return Option.none<CallerOutcome>();
  const { rejected } = yield* Schema.decodeUnknownEffect(Replayed)(replay);

  return Option.some<CallerOutcome>(rejected === 1 ? "conflict" : "settled");
});

const CodeRow = Schema.Struct({
  user_id: UserId,
  expires_at_ms: Schema.Int,
  claimed: Schema.Literals([0, 1]),
});

const lookupCode = Effect.fn(function* (
  inbound: CallerInbound,
  code: WhatsAppConnectCode,
  now: number
) {
  const sql = yield* SqliteClient;
  const digest = yield* connectCodeDigest(code);

  const [raw] =
    yield* sql`SELECT c.user_id,c.expires_at_ms,(c.portfolio IS NOT NULL AND (c.portfolio<>${inbound.caller.portfolio} OR c.bsuid<>${inbound.caller.bsuid})) AS claimed FROM whatsapp_connect_codes c WHERE c.digest=${digest}`;

  if (raw === undefined) return ConnectCodeLookup.Unusable();
  const row = yield* Schema.decodeUnknownEffect(CodeRow)(raw);

  if (row.expires_at_ms <= now || row.claimed === 1 || (yield* holdsWhatsAppRoute(row.user_id))) {
    return ConnectCodeLookup.Unusable();
  }

  return Option.isSome(inbound.phoneSuffix)
    ? ConnectCodeLookup.Live({ user: row.user_id, code: digest, expiresAt: row.expires_at_ms })
    : ConnectCodeLookup.Unverified({ user: row.user_id, code: digest });
});

const textContent = Effect.fn(function* (inbound: CallerInbound, text: string, now: number) {
  const code = findConnectCode(text);

  if (Option.isSome(code)) {
    return CallerContent.Connect({ lookup: yield* lookupCode(inbound, code.value, now) });
  }

  const typed = Schema.decodeOption(Schema.NonEmptyString)(text);

  if (Option.isNone(typed)) return CallerContent.Text();
  const reply = yield* decideConsentReply(ReplyContent.cases.Text.make({ text: typed.value }));

  return Predicate.isTagged(reply, "Declined") ? CallerContent.Decline() : CallerContent.Text();
});

const contentOf = (
  inbound: CallerInbound,
  now: number
): Effect.Effect<CallerContent, Effect.Error<ReturnType<typeof textContent>>, SqliteClient> =>
  CallerInboundContent.match(inbound.content, {
    Accept: () => Effect.succeed(CallerContent.Accept()),
    LoginNumber: () => Effect.succeed(CallerContent.Other()),
    Other: () => Effect.succeed(CallerContent.Other()),
    Text: ({ text }) => textContent(inbound, text, now),
  });

const ConnectColumns = {
  connect_user: Schema.OptionFromNullOr(UserId),
  connect_code: Schema.OptionFromNullOr(Sha256Digest),
  connect_expires_at_ms: Schema.OptionFromNullOr(Schema.Int),
};

const RoutedExchange = Schema.Array(Schema.Struct(ConnectColumns));

const routedPurpose = Effect.fn(function* (attempt: string) {
  const sql = yield* SqliteClient;

  const [row] = yield* Schema.decodeUnknownEffect(RoutedExchange)(
    yield* sql`SELECT connect_user,connect_code,connect_expires_at_ms FROM whatsapp_consent_exchanges WHERE id=${attempt}`
  );

  return row === undefined ? ExchangePurpose.Signup() : purposeOf(row);
});

const ExchangeRow = Schema.Struct({
  id: PendingConsentExchangeId,
  endpoint: WhatsAppBusinessPhoneNumberId,
  revision: DisclosureRevision,
  expires_at_ms: Schema.Int,
  ...ConnectColumns,
  decision: Schema.OptionFromNullOr(Schema.Literal("accepted")),
  outbound: Schema.OptionFromNullOr(WhatsAppProviderMessageId),
  sent_at_ms: Schema.OptionFromNullOr(Schema.Int),
});

const purposeOf = (
  row: typeof ExchangeRow.Type | (typeof RoutedExchange.Type)[number]
): ExchangePurpose =>
  Option.match(
    Option.all({
      user: row.connect_user,
      code: row.connect_code,
      expiresAt: row.connect_expires_at_ms,
    }),
    {
      onNone: (): ExchangePurpose => ExchangePurpose.Signup(),
      onSome: (connection): ExchangePurpose => ExchangePurpose.Connect(connection),
    }
  );

const invitedState = (row: typeof ExchangeRow.Type): CallerState =>
  Option.match(
    Option.all({
      user: Option.flatMap(row.decision, () => row.connect_user),
      expiresAt: row.connect_expires_at_ms,
    }),
    {
      onSome: (confirming) => CallerState.Confirming({ ...confirming, exchange: row.id }),
      onNone: () =>
        CallerState.Invited({
          exchange: row.id,
          purpose: purposeOf(row),
          revision: row.revision,
          endpoint: row.endpoint,
          expiresAt: row.expires_at_ms,
          invitation: Option.zipWith(row.outbound, row.sent_at_ms, (outbound, sentAt) => ({
            outbound,
            sentAt,
          })),
        }),
    }
  );

const getCallerState = Effect.fn(function* (inbound: CallerInbound) {
  const sql = yield* SqliteClient;
  const { portfolio, bsuid } = inbound.caller;

  const route = yield* findWhatsAppRoute(inbound.caller);

  if (Option.isSome(route)) {
    const { user, attempt, established, committed, confirmed, fenced } = route.value;

    if (fenced) return CallerState.Fenced();

    if (established || (committed && confirmed)) return CallerState.Member({ user });

    if (committed) return CallerState.Reserved({ user, purpose: ExchangePurpose.Signup() });

    return CallerState.Reserved({ user, purpose: yield* routedPurpose(attempt) });
  }

  const replyTo = Option.getOrNull(inbound.replyTo);

  const [exchange] =
    yield* sql`SELECT e.id,e.endpoint,json_extract(e.disclosure_json,'$.revision') AS revision,e.expires_at_ms,e.connect_user,e.connect_code,e.connect_expires_at_ms,e.decision,s.outbound,s.sent_at_ms FROM whatsapp_consent_exchanges e LEFT JOIN whatsapp_consent_sends s ON s.exchange_id=e.id AND s.kind IN('invitation','connection_invitation') AND s.outbound=${replyTo} WHERE e.portfolio=${portfolio} AND e.bsuid=${bsuid} AND (e.decision IS NULL OR e.connect_user IS NOT NULL) ORDER BY e.created_at_ms DESC LIMIT 1`;

  return exchange === undefined
    ? CallerState.Stranger()
    : invitedState(yield* Schema.decodeUnknownEffect(ExchangeRow)(exchange));
});

const recordReply = Effect.fn(function* (
  inbound: CallerInbound,
  reply: Readonly<{ kind: CallerReplyKind; exchange: Option.Option<PendingConsentExchangeId> }>
) {
  const sql = yield* SqliteClient;
  const exchange = Option.getOrNull(reply.exchange);
  yield* sql`INSERT INTO whatsapp_consent_sends(inbound,portfolio,bsuid,exchange_id,kind,expires_at_ms) VALUES(${inbound.message},${inbound.caller.portfolio},${inbound.caller.bsuid},${exchange},${reply.kind},${inbound.receivedAt + dayMs})`;

  return yield* answer(CallerAnswer.cases.Reply.make({ kind: reply.kind }));
});

const chargeReply = (inbound: CallerInbound): ReturnType<typeof chargeBootstrapWindows> =>
  chargeBootstrapWindows([
    { scope: "whatsapp-sends", limit: 1000, duration: hourMs },
    { scope: callerScope(inbound), limit: 6, duration: dayMs },
  ]);

const reply = Effect.fn(function* (
  inbound: CallerInbound,
  sent: Readonly<{
    kind: CallerReplyKind;
    exchange: Option.Option<PendingConsentExchangeId>;
    before: Effect.Effect<void, CallerUnavailable, SqliteClient>;
  }>
) {
  const refusal = yield* chargeReply(inbound);

  if (Option.isSome(refusal)) return yield* answered("limited");

  return yield* Effect.gen(function* () {
    yield* sent.before;

    return yield* recordReply(inbound, sent);
  }).pipe(withStoreCapacity("growth"));
});

const closeOpenExchanges = Effect.fn(function* (inbound: CallerInbound) {
  const sql = yield* SqliteClient;
  const routed = routedAttempt("whatsapp_consent_exchanges.id");

  yield* sql.unsafe(
    "DELETE FROM whatsapp_consent_exchanges WHERE portfolio=? AND bsuid=? AND NOT " + routed.sql,
    [inbound.caller.portfolio, inbound.caller.bsuid, ...routed.params]
  );
});

const openExchange = Effect.fn(function* (
  inbound: CallerInbound,
  purpose: ExchangePurpose,
  now: number
) {
  const sql = yield* SqliteClient;
  const id = PendingConsentExchangeId.make(newId());

  const snapshot = yield* Schema.encodeEffect(Schema.fromJsonString(DisclosureSnapshot))(
    ExchangePurpose.$is("Signup")(purpose)
      ? whatsappSignupDisclosure()
      : whatsappConnectDisclosure()
  );

  const expiresAt = now + exchangeLifetimeMs;

  yield* closeOpenExchanges(inbound);

  if (ExchangePurpose.$is("Signup")(purpose)) {
    yield* sql`INSERT INTO whatsapp_consent_exchanges(id,portfolio,bsuid,endpoint,initiating_message,disclosure_json,created_at_ms,expires_at_ms) VALUES(${id},${inbound.caller.portfolio},${inbound.caller.bsuid},${inbound.caller.endpoint},${inbound.message},${snapshot},${now},${expiresAt})`;

    return id;
  }

  const [code] = yield* Schema.decodeUnknownEffect(
    Schema.Array(Schema.Struct({ expires_at_ms: Schema.Int }))
  )(
    yield* sql`UPDATE whatsapp_connect_codes SET portfolio=${inbound.caller.portfolio},bsuid=${inbound.caller.bsuid} WHERE digest=${purpose.code} AND user_id=${purpose.user} AND expires_at_ms>${now} AND (portfolio IS NULL OR (portfolio=${inbound.caller.portfolio} AND bsuid=${inbound.caller.bsuid})) RETURNING expires_at_ms`
  );

  if (code === undefined) return yield* new CallerUnavailable({ cause: "code_claimed" });
  yield* sql`INSERT INTO whatsapp_consent_exchanges(id,portfolio,bsuid,endpoint,initiating_message,disclosure_json,created_at_ms,expires_at_ms,connect_user,connect_code,connect_expires_at_ms) VALUES(${id},${inbound.caller.portfolio},${inbound.caller.bsuid},${inbound.caller.endpoint},${inbound.message},${snapshot},${now},${expiresAt},${purpose.user},${purpose.code},${code.expires_at_ms})`;

  return id;
});

const invite = Effect.fn(function* (
  inbound: CallerInbound,
  step: Readonly<{ purpose: ExchangePurpose; reuse: Option.Option<PendingConsentExchangeId> }>,
  now: number
) {
  const refusal = yield* chargeReply(inbound);

  if (Option.isSome(refusal)) return yield* answered("limited");

  return yield* Effect.gen(function* () {
    const exchange = Option.isSome(step.reuse)
      ? step.reuse.value
      : yield* openExchange(inbound, step.purpose, now);

    return yield* recordReply(inbound, {
      kind: ExchangePurpose.$is("Signup")(step.purpose) ? "invitation" : "connection_invitation",
      exchange: Option.some(exchange),
    });
  }).pipe(withStoreCapacity("growth"));
});

const ConsentRow = Schema.Struct({
  disclosure_json: Schema.String,
  outbound: WhatsAppProviderMessageId,
});

const consentEvidence = Effect.fn(function* (
  inbound: CallerInbound,
  exchange: PendingConsentExchangeId
) {
  const sql = yield* SqliteClient;
  const replyTo = Option.getOrNull(inbound.replyTo);

  const [raw] =
    yield* sql`SELECT e.disclosure_json,s.outbound FROM whatsapp_consent_exchanges e JOIN whatsapp_consent_sends s ON s.exchange_id=e.id AND s.kind IN('invitation','connection_invitation') AND s.outbound=${replyTo} WHERE e.id=${exchange}`;

  const row = yield* Schema.decodeUnknownEffect(ConsentRow)(raw);

  return {
    exchange,
    disclosure: row.disclosure_json,
    disclosureMessage: row.outbound,
    decisionMessage: inbound.message,
    decidedAt: inbound.occurredAt,
    receivedAt: inbound.receivedAt,
  };
});

const SignupRow = Schema.Struct({
  user_id: UserId,
  disclosure_json: Schema.String,
  disclosure_message: WhatsAppProviderMessageId,
  decision_message: WhatsAppProviderMessageId,
  decided_at_ms: Schema.Int,
  decision_received_at_ms: Schema.Int,
  endpoint: WhatsAppBusinessPhoneNumberId,
  id: PendingConsentExchangeId,
});

const findReservedAttempt = Effect.fn(function* (inbound: CallerInbound, user: UserId) {
  const route = Option.filter(
    yield* findWhatsAppRoute(inbound.caller),
    (held) => held.user === user && !held.established
  );

  return Option.map(route, (held) => PendingConsentExchangeId.make(held.attempt));
});

const getReservation = Effect.fn(function* (
  inbound: CallerInbound,
  user: UserId,
  attempt: PendingConsentExchangeId
) {
  const sql = yield* SqliteClient;

  const [raw] =
    yield* sql`SELECT id,user_id,endpoint,disclosure_json,disclosure_message,decision_message,decided_at_ms,decision_received_at_ms FROM whatsapp_consent_exchanges WHERE id=${attempt} AND user_id=${user} AND decision='accepted' AND expires_at_ms>${inbound.receivedAt}`;

  if (raw === undefined) return Option.none<typeof SignupReservation.Type>();
  const row = yield* Schema.decodeUnknownEffect(SignupRow)(raw);

  return Option.some(
    yield* Schema.decodeEffect(SignupReservation)({
      user: row.user_id,
      caller: { ...inbound.caller, endpoint: row.endpoint },
      consent: {
        exchange: row.id,
        disclosure: row.disclosure_json,
        disclosureMessage: row.disclosure_message,
        decisionMessage: row.decision_message,
        decidedAt: row.decided_at_ms,
        receivedAt: row.decision_received_at_ms,
      },
    })
  );
});

const establish = (
  user: UserId,
  exchange: PendingConsentExchangeId
): ReturnType<typeof establishWhatsAppRoute> => establishWhatsAppRoute({ user, attempt: exchange });

const release = Effect.fn(function* (user: UserId, exchange: PendingConsentExchangeId) {
  const sql = yield* SqliteClient;

  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* releaseCommittedWhatsAppRoute({ user, attempt: exchange });
      yield* sql`DELETE FROM whatsapp_consent_exchanges WHERE id=${exchange}`;
    })
  );
});

const post = Effect.fn(function* (store: Pick<Fetcher, "fetch">, url: string, body: string) {
  return yield* Effect.tryPromise({
    try: (signal) => store.fetch(url, { method: "POST", body, signal }),
    catch: (cause) => new CallerUnavailable({ cause }),
  });
});

const keepSignupRoute = Effect.fn(function* (
  inbound: CallerInbound,
  user: UserId,
  exchange: PendingConsentExchangeId
) {
  const route = yield* findWhatsAppRouteForAttempt({ user, attempt: exchange });

  if (Option.isSome(route)) return true;

  return yield* reserveWhatsAppRoute({ ...inbound.caller, user, attempt: exchange });
});

const establishSignupRoute = Effect.fn(function* (
  user: UserId,
  exchange: PendingConsentExchangeId
) {
  const established = yield* establish(user, exchange).pipe(
    Effect.tapError((cause) =>
      Effect.logWarning({ component: "onboarding", operation: "establishSignupRoute", cause })
    ),
    Effect.result
  );

  if (Result.isSuccess(established) && established.success) return true;

  yield* Effect.logWarning({
    component: "onboarding",
    operation: "establishSignupRoute",
    outcome: "deferred",
  });

  return false;
});

const commitSignup = Effect.fn(function* (inbound: CallerInbound, user: UserId, users: Users) {
  const attempt = yield* findReservedAttempt(inbound, user);

  const reservation = yield* Option.match(attempt, {
    onNone: () => Effect.succeedNone,
    onSome: (exchange) => getReservation(inbound, user, exchange),
  });

  if (Option.isNone(reservation)) {
    const route = yield* findWhatsAppRoute(inbound.caller);

    if (Option.exists(route, (held) => held.user === user && held.committed)) {
      return "committed" as const;
    }

    yield* Option.match(attempt, {
      onNone: () => Effect.void,
      onSome: (exchange) => release(user, exchange),
    });

    return "released" as const;
  }

  const exchange = reservation.value.consent.exchange;

  if (!(yield* keepSignupRoute(inbound, user, exchange))) {
    return yield* new CallerUnavailable({ cause: "route_missing" });
  }

  yield* commitWhatsAppRoute({ user, attempt: exchange });

  const body = yield* Schema.encodeEffect(Schema.fromJsonString(SignupReservation))(
    reservation.value
  );

  const created = yield* post(users.getByName(user), localSignupUrl, body);

  if (created.status === refusedStatus) {
    yield* release(user, exchange);

    return "released" as const;
  }

  if (!created.ok) return yield* new CallerUnavailable({ cause: created.status });

  yield* confirmWhatsAppRoute({ user, attempt: exchange });

  return (yield* establishSignupRoute(user, exchange))
    ? ("routed" as const)
    : ("committed" as const);
});

const reserveSignup = Effect.fn(function* (
  inbound: CallerInbound,
  exchange: PendingConsentExchangeId
) {
  const sql = yield* SqliteClient;
  const consent = yield* consentEvidence(inbound, exchange);
  const user = UserId.make(newId());

  return yield* Effect.gen(function* () {
    const reserved = yield* reserveWhatsAppRoute({
      ...inbound.caller,
      user,
      attempt: exchange,
    });

    if (!reserved) return Option.none<UserId>();

    const accepted =
      yield* sql`UPDATE whatsapp_consent_exchanges SET decision='accepted',decision_message=${consent.decisionMessage},disclosure_message=${consent.disclosureMessage},decided_at_ms=${consent.decidedAt},decision_received_at_ms=${consent.receivedAt},user_id=${user} WHERE id=${exchange} AND decision IS NULL RETURNING 1`;

    if (accepted.length !== 1) {
      yield* releaseWhatsAppRoute({ user, attempt: exchange });

      return Option.none<UserId>();
    }

    return Option.some(user);
  }).pipe(withStoreCapacity("growth"));
});

type ConnectStep = Readonly<{
  exchange: PendingConsentExchangeId;
  user: UserId;
  code: Sha256Digest;
}>;

const reportSetback = Effect.fn(function* (
  users: Users,
  connection: Option.Option<ConnectionRef>,
  setback: WhatsAppConnectionSetback
) {
  if (Option.isNone(connection)) return;
  const { user, code } = connection.value;

  const body = yield* Schema.encodeEffect(Schema.fromJsonString(WhatsAppConnectionSetbackReport))({
    user,
    code,
    setback,
  });

  const reported = yield* post(users.getByName(user), localConnectionSetbackUrl, body);

  if (!reported.ok) return yield* new CallerUnavailable({ cause: reported.status });
});

const refuseOffer = Effect.fn(function* (inbound: CallerInbound, step: ConnectStep, users: Users) {
  const sql = yield* SqliteClient;
  yield* reportSetback(users, Option.some(step), "phone_missing");

  return yield* reply(inbound, {
    kind: "phone_missing",
    exchange: Option.none(),
    before: contain(
      Effect.gen(function* () {
        yield* sql`DELETE FROM whatsapp_consent_exchanges WHERE id=${step.exchange}`;
        yield* sql`UPDATE whatsapp_connect_codes SET portfolio=NULL,bsuid=NULL WHERE digest=${step.code} AND portfolio=${inbound.caller.portfolio} AND bsuid=${inbound.caller.bsuid}`;
      })
    ),
  });
});

const offerConnection = Effect.fn(function* (
  inbound: CallerInbound,
  step: ConnectStep,
  users: Users
) {
  if (Option.isNone(inbound.phoneSuffix)) return yield* refuseOffer(inbound, step, users);
  const sql = yield* SqliteClient;
  const consent = yield* consentEvidence(inbound, step.exchange);

  const body = yield* Schema.encodeEffect(Schema.fromJsonString(WhatsAppConnectionOffer))({
    user: step.user,
    code: step.code,
    caller: inbound.caller,
    phoneSuffix: inbound.phoneSuffix.value,
    consent,
  });

  const offered = yield* post(users.getByName(step.user), localConnectionOfferUrl, body);

  if (offered.status === refusedStatus) {
    return yield* reply(inbound, {
      kind: "code_refused",
      exchange: Option.none(),
      before: contain(
        Effect.gen(function* () {
          yield* sql`DELETE FROM whatsapp_consent_exchanges WHERE id=${step.exchange}`;
          yield* sql`DELETE FROM whatsapp_connect_codes WHERE digest=${step.code}`;
        })
      ),
    });
  }

  if (!offered.ok) return yield* new CallerUnavailable({ cause: offered.status });

  return yield* reply(inbound, {
    kind: "confirm_on_web",
    exchange: Option.some(step.exchange),
    before:
      sql`UPDATE whatsapp_consent_exchanges SET decision='accepted',decision_message=${consent.decisionMessage},disclosure_message=${consent.disclosureMessage},decided_at_ms=${consent.decidedAt},decision_received_at_ms=${consent.receivedAt},user_id=${step.user} WHERE id=${step.exchange} AND decision IS NULL`.pipe(
        Effect.asVoid,
        contain
      ),
  });
});

const checkAttached = Effect.fn(function* (inbound: CallerInbound, user: UserId, users: Users) {
  const body = yield* Schema.encodeEffect(Schema.fromJsonString(ChannelCallerCheck))({
    portfolio: inbound.caller.portfolio,
    bsuid: inbound.caller.bsuid,
  });

  const check = yield* post(users.getByName(user), localCallerUrl, body);

  if (check.status === unattachedStatus) return false;

  return check.ok ? true : yield* new CallerUnavailable({ cause: check.status });
});

const ConnectAttempt = Schema.Struct({
  id: PendingConsentExchangeId,
  connect_expires_at_ms: Schema.Int,
});

const resumeConnection = Effect.fn(function* (
  inbound: CallerInbound,
  user: UserId,
  { users, now }: Readonly<{ users: Users; now: number }>
) {
  const sql = yield* SqliteClient;

  const reserved = yield* findReservedAttempt(inbound, user);

  if (Option.isNone(reserved)) return Option.none<UserId>();

  const [attempt] = yield* Schema.decodeUnknownEffect(Schema.Array(ConnectAttempt))(
    yield* sql`SELECT id,connect_expires_at_ms FROM whatsapp_consent_exchanges WHERE id=${reserved.value}`
  );

  if (attempt === undefined) return Option.none<UserId>();

  if (yield* checkAttached(inbound, user, users)) {
    if (yield* establish(user, attempt.id)) {
      yield* sql`DELETE FROM whatsapp_connect_codes WHERE user_id=${user}`;

      return Option.some(user);
    }

    return Option.none<UserId>();
  }

  if (attempt.connect_expires_at_ms <= now) yield* release(user, attempt.id);

  return Option.none<UserId>();
});

const forgetExchangeSends = Effect.fn(function* (close: PendingConsentExchangeId) {
  const sql = yield* SqliteClient;
  yield* sql`DELETE FROM whatsapp_consent_sends WHERE exchange_id=${close}`;
});

const deleteExchange = Effect.fn(function* (close: PendingConsentExchangeId) {
  const sql = yield* SqliteClient;
  const reserved = reservedAttempt("whatsapp_consent_exchanges.id");

  yield* sql.unsafe("DELETE FROM whatsapp_consent_exchanges WHERE id=? AND NOT " + reserved.sql, [
    close,
    ...reserved.params,
  ]);
});

const routeMember = Effect.fn(function* (inbound: CallerInbound, user: UserId, users: Users) {
  return (yield* checkAttached(inbound, user, users))
    ? yield* routed(user)
    : yield* answered("conflict");
});

const decide = Effect.fn(function* (inbound: CallerInbound, now: number) {
  const state = yield* getCallerState(inbound);

  const afterDisclosure = CallerState.$match(state, {
    Invited: ({ endpoint, invitation }) =>
      Option.match(invitation, {
        onNone: () => false,
        onSome: (sent) =>
          followsDisclosure({
            disclosure: { endpoint, at: sent.sentAt },
            decision: { endpoint: inbound.caller.endpoint, at: inbound.occurredAt },
          }),
      }),
    Stranger: () => false,
    Fenced: () => false,
    Confirming: () => false,
    Reserved: () => false,
    Member: () => false,
  });

  const message: CallerMessage = {
    content: yield* contentOf(inbound, now),
    replyTo: inbound.replyTo,
    endpoint: inbound.caller.endpoint,
    occurredAt: inbound.occurredAt,
    followsDisclosure: afterDisclosure,
  };

  return decideCaller({
    state,
    message,
    now,
    revisions: {
      signup: whatsappSignupDisclosure().revision,
      connect: whatsappConnectDisclosure().revision,
    },
  });
});

const connectionOf = (purpose: ExchangePurpose): Option.Option<ConnectionRef> =>
  ExchangePurpose.$match(purpose, {
    Signup: () => Option.none(),
    Connect: ({ user, code }) => Option.some({ user, code }),
  });

const setbacks: Readonly<Record<CallerRefusal, Option.Option<WhatsAppConnectionSetback>>> = {
  code_refused: Option.none(),
  connection_expired: Option.none(),
  phone_missing: Option.some("phone_missing"),
  already_connected: Option.some("already_connected"),
};

const applyAccept = (
  inbound: CallerInbound,
  { exchange, purpose }: Readonly<{ exchange: PendingConsentExchangeId; purpose: ExchangePurpose }>,
  context: Readonly<{ users: Users; now: number }>
): Effect.Effect<Response, CallerUnavailable, Admission> =>
  ExchangePurpose.$match(purpose, {
    Signup: () =>
      reserveSignup(inbound, exchange).pipe(
        contain,
        Effect.flatMap((reserved) =>
          Option.match(reserved, {
            onNone: () => admit(inbound, context),
            onSome: (user) => resumeSignup(inbound, user, context),
          })
        )
      ),
    Connect: ({ user, code }) =>
      contain(offerConnection(inbound, { exchange, user, code }, context.users)),
  });

const applyStep = (
  inbound: CallerInbound,
  step: CallerStep,
  context: Readonly<{ users: Users; now: number }>
): Effect.Effect<Response, CallerUnavailable, Admission> =>
  CallerStep.$match(step, {
    Route: ({ user }) => contain(routeMember(inbound, user, context.users)),
    Ignore: () => contain(answered("settled")),
    Conflict: () => contain(answered("conflict")),
    Invite: (invitation) => contain(invite(inbound, invitation, context.now)),
    Decline: ({ close, purpose }) =>
      contain(
        Effect.gen(function* () {
          yield* reportSetback(context.users, connectionOf(purpose), "declined");

          return yield* reply(inbound, {
            kind: ExchangePurpose.$is("Signup")(purpose) ? "declined" : "connection_declined",
            exchange: Option.none(),
            before: deleteExchange(close).pipe(contain),
          });
        })
      ),
    Refuse: ({ reply: kind, connection, close }) =>
      contain(
        Effect.gen(function* () {
          yield* Option.match(setbacks[kind], {
            onNone: () => Effect.void,
            onSome: (setback) => reportSetback(context.users, connection, setback),
          });

          return yield* reply(inbound, {
            kind,
            exchange: Option.none(),
            before: close.pipe(
              Option.match({
                onNone: () => Effect.void,
                onSome: (exchange) => forgetExchangeSends(exchange),
              }),
              contain
            ),
          });
        })
      ),
    AwaitConfirmation: () =>
      contain(
        reply(inbound, { kind: "confirm_on_web", exchange: Option.none(), before: Effect.void })
      ),
    Accept: (accepted) => applyAccept(inbound, accepted, context),
    Resume: ({ user, purpose }) =>
      ExchangePurpose.$match(purpose, {
        Signup: () => resumeSignup(inbound, user, context),
        Connect: () =>
          resumeConnection(inbound, user, context).pipe(
            Effect.flatMap((connected) =>
              Option.match(connected, { onNone: () => answered("settled"), onSome: routed })
            ),
            contain
          ),
      }),
  });

const resumeSignup = (
  inbound: CallerInbound,
  user: UserId,
  context: Readonly<{ users: Users; now: number }>
): Effect.Effect<Response, CallerUnavailable, Admission> =>
  commitSignup(inbound, user, context.users).pipe(
    contain,
    Effect.flatMap((created) =>
      created === "released"
        ? decide(inbound, context.now).pipe(
            contain,
            Effect.flatMap((step) =>
              CallerStep.$is("Resume")(step)
                ? contain(answered("conflict"))
                : applyStep(inbound, step, context)
            )
          )
        : contain(routed(user))
    )
  );

const replayable = (step: CallerStep): boolean =>
  !CallerStep.$is("Route")(step) &&
  !CallerStep.$is("Resume")(step) &&
  !CallerStep.$is("Ignore")(step);

const admit = (
  inbound: CallerInbound,
  context: Readonly<{ users: Users; now: number }>
): Effect.Effect<Response, CallerUnavailable, Admission> =>
  decide(inbound, context.now).pipe(
    contain,
    Effect.flatMap((step) =>
      Effect.flatMap(
        replayable(step) ? contain(findReplay(inbound)) : Effect.succeedNone,
        (replay) =>
          Option.match(replay, {
            onSome: (outcome) => contain(answered(outcome)),
            onNone: () => applyStep(inbound, step, context),
          })
      )
    )
  );

export const admitDirectoryCaller = Effect.fn(function* (inbound: CallerInbound, users: Users) {
  return yield* admit(inbound, { users, now: yield* Clock.currentTimeMillis });
});

export const recordCallerReply = Effect.fn(function* (request: Request) {
  const sent = yield* Schema.decodeEffect(Schema.fromJsonString(CallerReplySent))(
    yield* Effect.tryPromise(() => request.text())
  );

  const sql = yield* SqliteClient;
  const now = yield* Clock.currentTimeMillis;

  const changed = yield* Option.match(sent.outbound, {
    onNone: () =>
      sql`UPDATE whatsapp_consent_sends SET rejected=1 WHERE inbound=${sent.inbound} AND outbound IS NULL RETURNING 1`,
    onSome: (outbound) =>
      sql`UPDATE whatsapp_consent_sends SET outbound=${outbound},sent_at_ms=${now} WHERE inbound=${sent.inbound} AND outbound IS NULL AND rejected=0 RETURNING 1`,
  });

  return new Response(null, { status: changed.length === 1 ? recordedStatus : refusedStatus });
});
