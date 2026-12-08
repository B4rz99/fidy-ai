import { BootstrapUnavailable, oauthRouteCommandUrl } from "../contract";
import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Clock, Effect, Option, Schema } from "effect";
import { UserId } from "../../../src/core/identity/contract";
import { OAuthConnectionId, OAuthCredentialId } from "../../../src/core/oauth-agents/contract";
import { requestedScopes } from "../../../src/core/oauth-agents/operations";
import { PATScopes } from "../../../src/core/tokens/contract";
import {
  OAuthAuthorization,
  OAuthRegistration,
  OAuthRequestId,
} from "../../../src/shell/oauth-agents/contract";
import {
  currentRouteReservation,
  directoryName,
  routeIssuedHeader,
} from "../../directory/contract";
import { newId } from "../../secret-material/operations";
import { withStoreCapacity } from "../../runtime/sqlite/operations";

export type Directory = Pick<DurableObjectNamespace, "getByName">;

const Route = Schema.Struct({
  kind: Schema.Literals(["code", "access", "refresh"]),
  digest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  record: Schema.String.check(Schema.isUUID()),
  expires: Schema.Int,
});

const Inspect = Schema.Struct({
  action: Schema.Literal("inspect"),
  requestId: OAuthRequestId,
});

const Finish = Schema.Struct({
  action: Schema.Literal("finish"),
  user: UserId,
  requestId: OAuthRequestId,
});

const Bind = Schema.Struct({
  action: Schema.Literal("bind"),
  user: UserId,
  requestId: OAuthRequestId,
});

const Claim = Schema.Struct({
  action: Schema.Literal("claim"),
  user: UserId,
  requestId: OAuthRequestId,
  scopes: PATScopes,
});

const RouteCode = Schema.Struct({
  action: Schema.Literal("routeCode"),
  user: UserId,
  requestId: OAuthRequestId,
  digest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  expires: Schema.Int,
});

const Reserve = Schema.Struct({
  action: Schema.Literal("reserve"),
  user: UserId,
  connection: OAuthConnectionId,
  operation: Schema.String,
  routes: Schema.NonEmptyArray(Route).check(Schema.isMaxLength(2)),
});

export const FrozenReview = Schema.Struct({
  request_json: Schema.fromJsonString(OAuthAuthorization),
  metadata_json: Schema.fromJsonString(OAuthRegistration),
  expires_at_ms: Schema.Int,
});

export const ClaimedReview = Schema.Struct({
  ...FrozenReview.fields,
  connection_id: OAuthConnectionId,
});

export const RoutedCode = Schema.Struct({
  connection_id: OAuthConnectionId,
  generation: Schema.Int,
});

export const Destination = Schema.Struct({
  user_id: UserId,
  connection_id: OAuthConnectionId,
  record_id: OAuthCredentialId,
});

const absentRecord = 404;

const scopeSubset = (requested: PATScopes, scopes: PATScopes): boolean =>
  scopes.every((scope) => requested.includes(scope));

const absent = (): Response => new Response(null, { status: absentRecord });

const claimReview = Effect.fn(function* (input: typeof Claim.Type, now: number) {
  const sql = yield* SqliteClient;

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const [row] =
        yield* sql`SELECT r.request_json,c.metadata_json,r.expires_at_ms FROM oauth_review_requests r JOIN oauth_public_clients c ON c.id=r.client_id WHERE r.id=${input.requestId} AND r.expires_at_ms>${now}`;

      if (row === undefined) return absent();

      const claimedReview = yield* Schema.decodeUnknownEffect(
        Schema.Struct({
          request_json: Schema.String,
          metadata_json: Schema.String,
          expires_at_ms: Schema.Int,
        })
      )(row);

      const pending = yield* Schema.decodeEffect(Schema.fromJsonString(OAuthAuthorization))(
        claimedReview.request_json
      );

      const requested = requestedScopes(Option.fromUndefinedOr(pending.scope));

      if (Option.isNone(requested) || !scopeSubset(requested.value, input.scopes)) {
        return absent();
      }

      const connectionId = OAuthConnectionId.make(newId());

      const [claimed] =
        yield* sql`UPDATE oauth_review_requests SET user_id=${input.user},connection_id=coalesce(connection_id,${connectionId}) WHERE id=${input.requestId} AND (user_id IS NULL OR user_id=${input.user}) AND expires_at_ms>${now} AND (user_id=${input.user} OR completed=0) AND NOT EXISTS(SELECT 1 FROM erasure_barriers WHERE user_id=${input.user}) AND (user_id=${input.user} OR (SELECT count(*) FROM oauth_review_requests open WHERE open.user_id=${input.user} AND open.id<>oauth_review_requests.id AND open.expires_at_ms>${now} AND open.completed=0)<5) RETURNING connection_id`;

      if (claimed === undefined) return absent();

      return Response.json({ ...claimedReview, connection_id: claimed.connection_id });
    })
  );
});

const routeCode = Effect.fn(function* (
  input: typeof RouteCode.Type,
  now: number,
  request: Request
) {
  if (!currentRouteReservation({ request, now })) {
    return yield* new BootstrapUnavailable({ cause: Option.none() });
  }

  if (input.expires <= now) return absent();
  const sql = yield* SqliteClient;

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const [routed] =
        yield* sql`UPDATE oauth_review_requests SET code_generation=code_generation+1 WHERE id=${input.requestId} AND user_id=${input.user} AND connection_id IS NOT NULL AND expires_at_ms>${now} RETURNING connection_id,code_generation`;

      if (routed === undefined) return absent();

      yield* sql`DELETE FROM oauth_routes WHERE kind='code' AND user_id=${input.user} AND operation=${input.requestId}`;
      yield* sql`INSERT INTO oauth_routes(kind,digest,user_id,connection_id,record_id,operation,expires_at_ms) VALUES('code',${input.digest},${input.user},${routed.connection_id},${routed.connection_id},${input.requestId},${input.expires})`;

      return Response.json({
        connection_id: routed.connection_id,
        generation: routed.code_generation,
      });
    })
  );
});

const inspectReview = Effect.fn(function* (input: typeof Inspect.Type, now: number) {
  const sql = yield* SqliteClient;

  const [row] =
    yield* sql`SELECT r.request_json,c.metadata_json,r.expires_at_ms FROM oauth_review_requests r JOIN oauth_public_clients c ON c.id=r.client_id WHERE r.id=${input.requestId} AND r.expires_at_ms>${now} AND r.completed=0 AND r.user_id IS NULL`;

  return row === undefined ? absent() : Response.json(row);
});

const finishReview = Effect.fn(function* (input: typeof Finish.Type) {
  const sql = yield* SqliteClient;

  yield* sql`UPDATE oauth_review_requests SET completed=1 WHERE id=${input.requestId} AND user_id=${input.user}`;

  return Response.json(true);
});

const bindReview = Effect.fn(function* (input: typeof Bind.Type, now: number) {
  const sql = yield* SqliteClient;

  yield* sql`UPDATE oauth_review_requests SET user_id=${input.user} WHERE id=${input.requestId} AND user_id IS NULL AND expires_at_ms>${now} AND (SELECT count(*) FROM oauth_review_requests WHERE user_id=${input.user} AND expires_at_ms>${now} AND completed=0)<5`;

  const [row] =
    yield* sql`SELECT r.request_json,c.metadata_json,r.expires_at_ms FROM oauth_review_requests r JOIN oauth_public_clients c ON c.id=r.client_id WHERE r.id=${input.requestId} AND r.user_id=${input.user} AND NOT EXISTS(SELECT 1 FROM erasure_barriers WHERE user_id=r.user_id) AND r.expires_at_ms>${now}`;

  return row === undefined ? absent() : Response.json(row);
});

const reserveRoutes = Effect.fn(function* (
  input: typeof Reserve.Type,
  now: number,
  request: Request
) {
  if (!currentRouteReservation({ request, now })) {
    return yield* new BootstrapUnavailable({ cause: Option.none() });
  }

  const sql = yield* SqliteClient;

  yield* Effect.forEach(
    input.routes,
    Effect.fnUntraced(function* (route) {
      if (route.expires <= now) return yield* new BootstrapUnavailable({ cause: Option.none() });
      yield* sql`INSERT INTO oauth_routes(kind,digest,user_id,connection_id,record_id,operation,expires_at_ms) VALUES(${route.kind},${route.digest},${input.user},${input.connection},${route.record},${input.operation},${route.expires}) ON CONFLICT DO NOTHING`;

      const exact =
        yield* sql`SELECT 1 FROM oauth_routes WHERE kind=${route.kind} AND digest=${route.digest} AND user_id=${input.user} AND connection_id=${input.connection} AND record_id=${route.record} AND operation=${input.operation} AND expires_at_ms=${route.expires}`;

      if (exact.length !== 1) return yield* new BootstrapUnavailable({ cause: Option.none() });
    }),
    { discard: true }
  );

  return Response.json(true);
});

export const register = Effect.fn(function* <A, Encoded>(
  directory: Directory,
  input:
    | typeof Inspect.Type
    | typeof Bind.Type
    | typeof Claim.Type
    | typeof RouteCode.Type
    | typeof Reserve.Type
    | typeof Finish.Type,
  codec: Schema.Codec<A, Encoded>
) {
  const issuedAt = yield* Clock.currentTimeMillis;
  const body = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(input);

  const result = yield* Effect.tryPromise((signal) =>
    directory.getByName(directoryName).fetch(oauthRouteCommandUrl, {
      method: "POST",
      headers: { [routeIssuedHeader]: String(issuedAt) },
      body,
      signal,
    })
  );

  if (result.status === absentRecord) return Option.none<A>();

  if (!result.ok) return yield* new BootstrapUnavailable({ cause: Option.none() });

  return Option.some(
    yield* Schema.decodeUnknownEffect(codec)(yield* Effect.tryPromise(() => result.json()))
  );
});

export const oauthCredentialCommand = Effect.fn(function* (request: Request) {
  const input = yield* Schema.decodeUnknownEffect(
    Schema.Union([Inspect, Bind, Claim, RouteCode, Reserve, Finish])
  )(yield* Effect.tryPromise(() => request.json()));

  const now = yield* Clock.currentTimeMillis;

  const handled = yield* Effect.gen(function* () {
    if (input.action === "inspect") return yield* inspectReview(input, now);

    if (input.action === "finish") return yield* finishReview(input);

    if (input.action === "bind") return yield* bindReview(input, now);

    if (input.action === "claim") return yield* claimReview(input, now);

    if (input.action === "routeCode") return yield* routeCode(input, now, request);

    return yield* reserveRoutes(input, now, request);
  }).pipe(withStoreCapacity("growth"));

  return handled;
});
