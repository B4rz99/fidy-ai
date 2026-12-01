import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Clock, Data, Effect, Option, Predicate, Schema } from "effect";
import { Hex } from "effect/encoding";
import {
  ConsentInboundContent,
  DisclosureSnapshot,
  PendingConsentExchangeId,
  Sha256Digest,
} from "../../../src/core/consent/contract";
import { decideConsentReply } from "../../../src/core/consent/operations";
import { UserId, WhatsAppBusinessPhoneNumberId } from "../../../src/core/identity/contract";
import {
  CallerContent,
  type CallerMessage,
  CallerState,
  CallerStep,
  ConnectCodeLookup,
  ExchangePurpose,
} from "../../../src/core/onboarding/contract";
import { decideCaller } from "../../../src/core/onboarding/operations";
import { WhatsAppProviderMessageId } from "../../../src/core/provider-evidence/contract";
import { localCallerUrl } from "../../directory/contract";
import { chargeBootstrapWindows } from "../../directory/operations";
import { withStoreCapacity } from "../../runtime/sqlite/operations";
import { digestBytes, newId } from "../../secret-material/operations";
import {
  CallerAnswer,
  type CallerInbound,
  CallerInboundContent,
  type CallerReplyKind,
  CallerReplySent,
  ConnectionOffer,
  SignupReservation,
  localConnectionOfferUrl,
  localSignupUrl,
} from "../contract";
import { SignupDisclosure } from "./disclosure";
import type { SqlClient } from "effect/sql";
import type { StoreCapacity } from "../../runtime/sqlite/contract";

type Users = Pick<DurableObjectNamespace, "getByName">;

type Admission = SqliteClient | SqlClient.SqlClient | StoreCapacity;

export class CallerUnavailable extends Data.TaggedError("CallerUnavailable")<{
  readonly cause: unknown;
}> {}

const contain = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, CallerUnavailable, R> =>
  Effect.mapError(effect, (cause) => new CallerUnavailable({ cause }));

const hourMs = 3_600_000;

const dayMs = 86_400_000;

const refusedStatus = 409;

const recordedStatus = 204;

const connectCommand = /^Conectar WhatsApp ([A-Z2-7]{26})$/u;

const ReplyContent = ConsentInboundContent.pipe(Schema.toTaggedUnion("_tag"));

const answer = (value: CallerAnswer): Effect.Effect<Response, Schema.SchemaError> =>
  Effect.map(Schema.encodeEffect(CallerAnswer)(value), (body) => Response.json(body));

const answered = (
  outcome: "settled" | "conflict" | "limited"
): Effect.Effect<Response, Schema.SchemaError> =>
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

  if (replay === undefined) return Option.none<"settled" | "conflict">();
  const { rejected } = yield* Schema.decodeUnknownEffect(Replayed)(replay);

  return Option.some(rejected === 1 ? ("conflict" as const) : ("settled" as const));
});

const CodeRow = Schema.Struct({
  user_id: UserId,
  expires_at_ms: Schema.Int,
  claimed: Schema.Literals([0, 1]),
  occupied: Schema.Literals([0, 1]),
});

const codeDigest = Effect.fn(function* (code: string) {
  return Sha256Digest.make(Hex.encode(yield* digestBytes(new TextEncoder().encode(code))));
});

const lookupCode = Effect.fn(function* (inbound: CallerInbound, code: string, now: number) {
  const sql = yield* SqliteClient;
  const digest = yield* codeDigest(code);

  const [raw] =
    yield* sql`SELECT c.user_id,c.expires_at_ms,(c.portfolio IS NOT NULL AND (c.portfolio<>${inbound.caller.portfolio} OR c.bsuid<>${inbound.caller.bsuid})) AS claimed,(EXISTS(SELECT 1 FROM whatsapp_routes w WHERE w.user_id=c.user_id) OR EXISTS(SELECT 1 FROM erasure_barriers b WHERE b.user_id=c.user_id)) AS occupied FROM whatsapp_connect_codes c WHERE c.digest=${digest}`;

  if (raw === undefined) return ConnectCodeLookup.Unusable();
  const row = yield* Schema.decodeUnknownEffect(CodeRow)(raw);

  return row.expires_at_ms > now && row.claimed === 0 && row.occupied === 0
    ? ConnectCodeLookup.Live({ user: row.user_id, code: digest })
    : ConnectCodeLookup.Unusable();
});

const textContent = Effect.fn(function* (inbound: CallerInbound, text: string, now: number) {
  const code = connectCommand.exec(text.trim())?.[1];

  if (code !== undefined) {
    return CallerContent.Connect({ lookup: yield* lookupCode(inbound, code, now) });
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
    Other: () => Effect.succeed(CallerContent.Other()),
    Text: ({ text }) => textContent(inbound, text, now),
  });

const RouteRow = Schema.Struct({
  user_id: UserId,
  established: Schema.Literals([0, 1]),
  fenced: Schema.Literals([0, 1]),
  connect_user: Schema.OptionFromNullOr(UserId),
  connect_code: Schema.OptionFromNullOr(Sha256Digest),
});

const ExchangeRow = Schema.Struct({
  id: PendingConsentExchangeId,
  endpoint: WhatsAppBusinessPhoneNumberId,
  revision: Schema.String,
  expires_at_ms: Schema.Int,
  connect_user: Schema.OptionFromNullOr(UserId),
  connect_code: Schema.OptionFromNullOr(Sha256Digest),
  decision: Schema.OptionFromNullOr(Schema.Literal("accepted")),
  outbound: Schema.OptionFromNullOr(WhatsAppProviderMessageId),
  sent_at_ms: Schema.OptionFromNullOr(Schema.Int),
});

const purposeOf = (
  row: Pick<typeof RouteRow.Type, "connect_user" | "connect_code">
): ExchangePurpose =>
  Option.match(
    Option.zipWith(row.connect_user, row.connect_code, (user, code) => ({ user, code })),
    {
      onNone: (): ExchangePurpose => ExchangePurpose.Signup(),
      onSome: (connection): ExchangePurpose => ExchangePurpose.Connect(connection),
    }
  );

const invitedState = (row: typeof ExchangeRow.Type): CallerState =>
  Option.match(
    Option.flatMap(row.decision, () => row.connect_user),
    {
      onSome: (user) => CallerState.Confirming({ user, expiresAt: row.expires_at_ms }),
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

const findCallerState = Effect.fn(function* (inbound: CallerInbound) {
  const sql = yield* SqliteClient;
  const { portfolio, bsuid } = inbound.caller;

  const [route] =
    yield* sql`SELECT w.user_id,w.established,EXISTS(SELECT 1 FROM erasure_barriers b WHERE b.user_id=w.user_id) AS fenced,e.connect_user,e.connect_code FROM whatsapp_routes w LEFT JOIN whatsapp_consent_exchanges e ON e.id=w.attempt_id WHERE w.portfolio=${portfolio} AND w.bsuid=${bsuid}`;

  if (route !== undefined) {
    const row = yield* Schema.decodeUnknownEffect(RouteRow)(route);

    if (row.fenced === 1) return CallerState.Fenced();

    return row.established === 1
      ? CallerState.Member({ user: row.user_id })
      : CallerState.Reserved({ user: row.user_id, purpose: purposeOf(row) });
  }

  const replyTo = Option.getOrNull(inbound.replyTo);

  const [exchange] =
    yield* sql`SELECT e.id,e.endpoint,json_extract(e.disclosure_json,'$.revision') AS revision,e.expires_at_ms,e.connect_user,e.connect_code,e.decision,s.outbound,s.sent_at_ms FROM whatsapp_consent_exchanges e LEFT JOIN whatsapp_consent_sends s ON s.exchange_id=e.id AND s.kind='invitation' AND s.outbound=${replyTo} WHERE e.portfolio=${portfolio} AND e.bsuid=${bsuid} AND (e.decision IS NULL OR e.connect_user IS NOT NULL) ORDER BY e.created_at_ms DESC LIMIT 1`;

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

const reply = Effect.fn(function* (
  inbound: CallerInbound,
  sent: Readonly<{
    kind: CallerReplyKind;
    exchange: Option.Option<PendingConsentExchangeId>;
    before: Effect.Effect<void, CallerUnavailable, SqliteClient>;
  }>
) {
  const refusal = yield* chargeBootstrapWindows([
    { scope: "whatsapp-sends", limit: 1000, duration: hourMs },
    { scope: callerScope(inbound), limit: 6, duration: dayMs },
  ]);

  if (Option.isSome(refusal)) return yield* answered("limited");

  return yield* Effect.gen(function* () {
    yield* sent.before;

    return yield* recordReply(inbound, sent);
  }).pipe(withStoreCapacity("growth"));
});

const closeOpenExchanges = Effect.fn(function* (inbound: CallerInbound) {
  const sql = yield* SqliteClient;
  yield* sql`DELETE FROM whatsapp_consent_exchanges WHERE portfolio=${inbound.caller.portfolio} AND bsuid=${inbound.caller.bsuid} AND NOT EXISTS(SELECT 1 FROM whatsapp_routes w WHERE w.attempt_id=whatsapp_consent_exchanges.id)`;
});

const openExchange = Effect.fn(function* (
  inbound: CallerInbound,
  purpose: ExchangePurpose,
  now: number
) {
  const sql = yield* SqliteClient;
  const id = PendingConsentExchangeId.make(newId());

  const snapshot = yield* Schema.encodeEffect(Schema.fromJsonString(DisclosureSnapshot))(
    yield* SignupDisclosure
  );

  yield* closeOpenExchanges(inbound);

  if (ExchangePurpose.$is("Signup")(purpose)) {
    yield* sql`INSERT INTO whatsapp_consent_exchanges(id,portfolio,bsuid,endpoint,initiating_message,disclosure_json,created_at_ms,expires_at_ms) VALUES(${id},${inbound.caller.portfolio},${inbound.caller.bsuid},${inbound.caller.endpoint},${inbound.message},${snapshot},${now},${now + dayMs})`;

    return id;
  }

  const [code] = yield* Schema.decodeUnknownEffect(
    Schema.Array(Schema.Struct({ expires_at_ms: Schema.Int }))
  )(
    yield* sql`UPDATE whatsapp_connect_codes SET portfolio=${inbound.caller.portfolio},bsuid=${inbound.caller.bsuid} WHERE digest=${purpose.code} AND user_id=${purpose.user} AND expires_at_ms>${now} RETURNING expires_at_ms`
  );

  if (code === undefined) return yield* new CallerUnavailable({ cause: "code_claimed" });
  yield* sql`INSERT INTO whatsapp_consent_exchanges(id,portfolio,bsuid,endpoint,initiating_message,disclosure_json,created_at_ms,expires_at_ms,connect_user,connect_code) VALUES(${id},${inbound.caller.portfolio},${inbound.caller.bsuid},${inbound.caller.endpoint},${inbound.message},${snapshot},${now},${code.expires_at_ms},${purpose.user},${purpose.code})`;

  return id;
});

const invite = Effect.fn(function* (
  inbound: CallerInbound,
  step: Readonly<{ purpose: ExchangePurpose; reuse: Option.Option<PendingConsentExchangeId> }>,
  now: number
) {
  const refusal = yield* chargeBootstrapWindows([
    { scope: "whatsapp-sends", limit: 1000, duration: hourMs },
    { scope: callerScope(inbound), limit: 6, duration: dayMs },
  ]);

  if (Option.isSome(refusal)) return yield* answered("limited");

  return yield* Effect.gen(function* () {
    const exchange = Option.isSome(step.reuse)
      ? step.reuse.value
      : yield* openExchange(inbound, step.purpose, now);

    return yield* recordReply(inbound, { kind: "invitation", exchange: Option.some(exchange) });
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
    yield* sql`SELECT e.disclosure_json,s.outbound FROM whatsapp_consent_exchanges e JOIN whatsapp_consent_sends s ON s.exchange_id=e.id AND s.kind='invitation' AND s.outbound=${replyTo} WHERE e.id=${exchange}`;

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

const findReservation = Effect.fn(function* (inbound: CallerInbound, user: UserId) {
  const sql = yield* SqliteClient;

  const [raw] =
    yield* sql`SELECT e.id,e.user_id,e.endpoint,e.disclosure_json,e.disclosure_message,e.decision_message,e.decided_at_ms,e.decision_received_at_ms FROM whatsapp_routes w JOIN whatsapp_consent_exchanges e ON e.id=w.attempt_id AND e.user_id=w.user_id WHERE w.portfolio=${inbound.caller.portfolio} AND w.bsuid=${inbound.caller.bsuid} AND w.user_id=${user} AND w.established=0 AND e.decision='accepted'`;

  const row = yield* Schema.decodeUnknownEffect(SignupRow)(raw);

  return yield* Schema.decodeEffect(SignupReservation)({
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
  });
});

const establish = Effect.fn(function* (user: UserId, exchange: PendingConsentExchangeId) {
  const sql = yield* SqliteClient;

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const fenced = yield* sql`SELECT 1 FROM erasure_barriers WHERE user_id=${user}`;

      if (fenced.length !== 0) return false;

      const changed =
        yield* sql`UPDATE whatsapp_routes SET established=1 WHERE user_id=${user} AND attempt_id=${exchange} AND established=0 RETURNING 1`;

      if (changed.length === 1) return true;

      const existing =
        yield* sql`SELECT 1 FROM whatsapp_routes WHERE user_id=${user} AND attempt_id=${exchange} AND established=1`;

      return existing.length === 1;
    })
  );
});

const release = Effect.fn(function* (user: UserId, exchange: PendingConsentExchangeId) {
  const sql = yield* SqliteClient;

  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`DELETE FROM whatsapp_routes WHERE user_id=${user} AND attempt_id=${exchange} AND established=0`;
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

const commitSignup = Effect.fn(function* (inbound: CallerInbound, user: UserId, users: Users) {
  const reservation = yield* findReservation(inbound, user);

  const body = yield* Schema.encodeEffect(Schema.fromJsonString(SignupReservation))(reservation);

  const created = yield* post(users.getByName(user), localSignupUrl, body);

  if (created.status === refusedStatus) {
    yield* release(user, reservation.consent.exchange);

    return Option.none<UserId>();
  }

  if (!created.ok) return yield* new CallerUnavailable({ cause: created.status });

  return (yield* establish(user, reservation.consent.exchange))
    ? Option.some(user)
    : Option.none<UserId>();
});

const reserveSignup = Effect.fn(function* (
  inbound: CallerInbound,
  exchange: PendingConsentExchangeId
) {
  const sql = yield* SqliteClient;
  const consent = yield* consentEvidence(inbound, exchange);
  const user = UserId.make(newId());

  return yield* Effect.gen(function* () {
    const reserved =
      yield* sql`INSERT INTO whatsapp_routes(portfolio,bsuid,user_id,attempt_id) VALUES(${inbound.caller.portfolio},${inbound.caller.bsuid},${user},${exchange}) ON CONFLICT DO NOTHING RETURNING 1`;

    if (reserved.length !== 1) return Option.none<UserId>();
    yield* sql`UPDATE whatsapp_consent_exchanges SET decision='accepted',decision_message=${consent.decisionMessage},disclosure_message=${consent.disclosureMessage},decided_at_ms=${consent.decidedAt},decision_received_at_ms=${consent.receivedAt},user_id=${user} WHERE id=${exchange} AND decision IS NULL`;

    return Option.some(user);
  }).pipe(withStoreCapacity("growth"));
});

const offerConnection = Effect.fn(function* (
  inbound: CallerInbound,
  step: Readonly<{ exchange: PendingConsentExchangeId; user: UserId; code: Sha256Digest }>,
  users: Users
) {
  const sql = yield* SqliteClient;
  const consent = yield* consentEvidence(inbound, step.exchange);

  const body = yield* Schema.encodeEffect(Schema.fromJsonString(ConnectionOffer))({
    user: step.user,
    code: step.code,
    caller: inbound.caller,
    phoneSuffix: inbound.phoneSuffix,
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
    before: contain(
      Effect.asVoid(
        sql`UPDATE whatsapp_consent_exchanges SET decision='accepted',decision_message=${consent.decisionMessage},disclosure_message=${consent.disclosureMessage},decided_at_ms=${consent.decidedAt},decision_received_at_ms=${consent.receivedAt},user_id=${step.user} WHERE id=${step.exchange} AND decision IS NULL`
      )
    ),
  });
});

const checkAttached = Effect.fn(function* (inbound: CallerInbound, user: UserId, users: Users) {
  const body = yield* Schema.encodeEffect(
    Schema.fromJsonString(Schema.toCodecJson(Schema.Unknown))
  )({ portfolio: inbound.caller.portfolio, bsuid: inbound.caller.bsuid });

  const check = yield* post(users.getByName(user), localCallerUrl, body);

  return check.ok;
});

const ConnectAttempt = Schema.Struct({ id: PendingConsentExchangeId, expires_at_ms: Schema.Int });

const resumeConnection = Effect.fn(function* (
  inbound: CallerInbound,
  user: UserId,
  { users, now }: Readonly<{ users: Users; now: number }>
) {
  const sql = yield* SqliteClient;

  const [attempt] = yield* Schema.decodeUnknownEffect(Schema.Array(ConnectAttempt))(
    yield* sql`SELECT e.id,e.expires_at_ms FROM whatsapp_routes w JOIN whatsapp_consent_exchanges e ON e.id=w.attempt_id WHERE w.portfolio=${inbound.caller.portfolio} AND w.bsuid=${inbound.caller.bsuid} AND w.user_id=${user} AND w.established=0`
  );

  if (attempt === undefined) return yield* new CallerUnavailable({ cause: "reservation_missing" });

  if (yield* checkAttached(inbound, user, users)) {
    if (yield* establish(user, attempt.id)) {
      yield* sql`DELETE FROM whatsapp_connect_codes WHERE user_id=${user}`;

      return Option.some(user);
    }

    return Option.none<UserId>();
  }

  if (attempt.expires_at_ms <= now) yield* release(user, attempt.id);

  return Option.none<UserId>();
});

const closeExchange = Effect.fn(function* (close: Option.Option<PendingConsentExchangeId>) {
  if (Option.isNone(close)) return;
  const sql = yield* SqliteClient;
  yield* sql`DELETE FROM whatsapp_consent_exchanges WHERE id=${close.value}`;
});

const routeMember = Effect.fn(function* (inbound: CallerInbound, user: UserId, users: Users) {
  return (yield* checkAttached(inbound, user, users))
    ? yield* routed(user)
    : yield* answered("conflict");
});

const decide = Effect.fn(function* (inbound: CallerInbound, now: number) {
  const disclosure = yield* SignupDisclosure;

  const message: CallerMessage = {
    content: yield* contentOf(inbound, now),
    replyTo: inbound.replyTo,
    endpoint: inbound.caller.endpoint,
    occurredAt: inbound.occurredAt,
  };

  return decideCaller({
    state: yield* findCallerState(inbound),
    message,
    now,
    revision: disclosure.revision,
  });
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
    Decline: ({ close }) =>
      contain(
        reply(inbound, {
          kind: "declined",
          exchange: Option.none(),
          before: closeExchange(close).pipe(contain),
        })
      ),
    Refuse: ({ reply: kind }) =>
      contain(reply(inbound, { kind, exchange: Option.none(), before: Effect.void })),
    AwaitConfirmation: () =>
      contain(
        reply(inbound, { kind: "confirm_on_web", exchange: Option.none(), before: Effect.void })
      ),
    Accept: ({ exchange, purpose }) =>
      ExchangePurpose.$match(purpose, {
        Signup: () =>
          Effect.flatMap(contain(reserveSignup(inbound, exchange)), (reserved) =>
            Option.match(reserved, {
              onNone: () => admit(inbound, context),
              onSome: (user) => resumeSignup(inbound, user, context),
            })
          ),
        Connect: ({ user, code }) =>
          contain(offerConnection(inbound, { exchange, user, code }, context.users)),
      }),
    Resume: ({ user, purpose }) =>
      ExchangePurpose.$match(purpose, {
        Signup: () => resumeSignup(inbound, user, context),
        Connect: () =>
          contain(
            Effect.flatMap(resumeConnection(inbound, user, context), (connected) =>
              Option.match(connected, { onNone: () => answered("settled"), onSome: routed })
            )
          ),
      }),
  });

const resumeSignup = (
  inbound: CallerInbound,
  user: UserId,
  context: Readonly<{ users: Users; now: number }>
): Effect.Effect<Response, CallerUnavailable, Admission> =>
  Effect.flatMap(contain(commitSignup(inbound, user, context.users)), (created) =>
    Option.match(created, {
      onSome: (routedUser) => contain(routed(routedUser)),
      onNone: () =>
        Effect.flatMap(contain(decide(inbound, context.now)), (step) =>
          CallerStep.$is("Resume")(step)
            ? contain(answered("conflict"))
            : applyStep(inbound, step, context)
        ),
    })
  );

const replayable = (step: CallerStep): boolean =>
  !CallerStep.$is("Route")(step) &&
  !CallerStep.$is("Resume")(step) &&
  !CallerStep.$is("Ignore")(step);

const admit = (
  inbound: CallerInbound,
  context: Readonly<{ users: Users; now: number }>
): Effect.Effect<Response, CallerUnavailable, Admission> =>
  Effect.flatMap(contain(decide(inbound, context.now)), (step) =>
    Effect.flatMap(replayable(step) ? contain(findReplay(inbound)) : Effect.succeedNone, (replay) =>
      Option.match(replay, {
        onSome: (outcome) => contain(answered(outcome)),
        onNone: () => applyStep(inbound, step, context),
      })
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
