import { Clock, Data, DateTime, Effect, Option, Schema } from "effect";
import { Hex } from "effect/encoding";
import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import {
  OAuthAuthorization,
  OAuthRegistration,
  OAuthReviewChoice,
  oauthIssuer,
  oauthResource,
} from "../../../src/shell/oauth-agents/contract";
import { Notice } from "../../../src/core/notices/contract";
import { stageNotice } from "../../notices/operations";
import {
  isReviewedOAuthExpiration,
  requestedScopes,
} from "../../../src/core/oauth-agents/operations";
import { PATScopes } from "../../../src/core/tokens/contract";
import {
  type FrozenBrowserHandoff,
  type OAuthBootstrapGrant,
  type RoutedBootstrapProof,
} from "../../directory/contract";
import { newId } from "../../secret-material/operations";

type Handoff = typeof FrozenBrowserHandoff.Type;

type OAuthGrant = typeof OAuthBootstrapGrant.Type;

export class BootstrapCommitUnavailable extends Data.TaggedError("BootstrapCommitUnavailable") {}

export class InvalidOAuthCompletion extends Data.TaggedError("InvalidOAuthCompletion") {}

const requireWrite = (
  rows: ReadonlyArray<unknown>
): Effect.Effect<void, BootstrapCommitUnavailable> =>
  rows.length === 1 ? Effect.void : Effect.fail(new BootstrapCommitUnavailable());

const frozenOAuthMaterial = Effect.fn(function* (
  handoff: Handoff,
  input: typeof RoutedBootstrapProof.Type
) {
  const choice = input.review;

  if (
    choice === undefined ||
    handoff.review_json === null ||
    handoff.oauth_request_json === null ||
    handoff.oauth_metadata_json === null ||
    handoff.oauth_expires_at_ms === null ||
    input.oauth === undefined
  ) {
    return Option.none();
  }

  const frozenChoice = yield* Schema.encodeEffect(Schema.fromJsonString(OAuthReviewChoice))(choice);

  if (frozenChoice !== handoff.review_json) return Option.none();

  const pending = yield* Schema.decodeEffect(Schema.fromJsonString(OAuthAuthorization))(
    handoff.oauth_request_json
  );

  const client = yield* Schema.decodeEffect(Schema.fromJsonString(OAuthRegistration))(
    handoff.oauth_metadata_json
  );

  return Option.some({
    choice,
    pending,
    client,
    grant: input.oauth,
    requestExpiresAt: handoff.oauth_expires_at_ms,
  });
});

type FrozenOAuthMaterial = Readonly<{
  choice: OAuthReviewChoice;
  pending: OAuthAuthorization;
  client: OAuthRegistration;
  grant: OAuthGrant;
  requestExpiresAt: number;
}>;

const reviewedOAuthCompletion = ({
  material,
  scopes,
  current,
}: Readonly<{
  material: FrozenOAuthMaterial;
  scopes: PATScopes;
  current: number;
}>): boolean =>
  material.choice.scopes.every((scope) => scopes.includes(scope)) &&
  material.requestExpiresAt > current &&
  material.grant.expiresAtMs > current &&
  isReviewedOAuthExpiration({
    current,
    reviewedAt: DateTime.toEpochMillis(material.choice.reviewedAt),
    expiresAt: DateTime.toEpochMillis(material.choice.expiresAt),
    lifetimeDays: material.choice.lifetimeDays,
  });

export const prepareOAuthCompletion = Effect.fn(function* (
  handoff: Handoff,
  input: typeof RoutedBootstrapProof.Type
) {
  const frozen = yield* frozenOAuthMaterial(handoff, input);

  if (Option.isNone(frozen)) return yield* new InvalidOAuthCompletion();

  const material = frozen.value;
  const scopes = requestedScopes(Option.fromUndefinedOr(material.pending.scope));
  const now = yield* Clock.currentTimeMillis;

  if (
    Option.isNone(scopes) ||
    !reviewedOAuthCompletion({ material, scopes: scopes.value, current: now })
  ) {
    return yield* new InvalidOAuthCompletion();
  }

  const digest = yield* Effect.fromResult(Hex.decode(material.grant.digest));

  const scopesJson = yield* Schema.encodeEffect(Schema.fromJsonString(PATScopes))(
    material.choice.scopes
  );

  const callback = new URL(material.pending.redirect_uri);
  callback.searchParams.set("code", material.grant.code);
  callback.searchParams.set("iss", oauthIssuer);

  if (material.pending.state !== undefined) {
    callback.searchParams.set("state", material.pending.state);
  }

  return {
    choice: material.choice,
    pending: material.pending,
    client: material.client,
    connectionId: material.grant.connectionId,
    digest,
    codeExpires: material.grant.expiresAtMs,
    expiresAt: DateTime.toEpochMillis(material.choice.expiresAt),
    scopesJson,
    requestExpiresAt: material.requestExpiresAt,
    callback: callback.href,
  };
});

export type OAuthCompletion = Effect.Success<ReturnType<typeof prepareOAuthCompletion>>;

export const rotateOAuthCompletion = Effect.fn(function* (
  handoff: Handoff,
  material: OAuthCompletion,
  now: number
) {
  const sql = yield* SqliteClient;

  yield* requireWrite(
    yield* sql`UPDATE oauth_connections SET code_digest=${material.digest},code_challenge=${material.pending.code_challenge},code_expires_at_ms=${material.codeExpires},code_consumed_at_ms=NULL WHERE id=${material.connectionId} AND request_id=${material.choice.requestId} AND user_id=${handoff.user_id} AND client_id=${material.pending.client_id} AND redirect_uri=${material.pending.redirect_uri} AND resource=${material.pending.resource} AND scopes_json=${material.scopesJson} AND expires_at_ms=${material.expiresAt} AND expires_at_ms>${now} AND revoked_at_ms IS NULL RETURNING 1`
  );
});

const OAuthGrantDetails = Schema.Struct({
  capabilities: PATScopes,
  expiresAt: Schema.Int,
  purpose: Schema.String,
});

export const recordOAuthCompletion = Effect.fn(function* (
  handoff: Handoff,
  material: OAuthCompletion,
  now: number
) {
  const sql = yield* SqliteClient;

  yield* requireWrite(
    yield* sql`INSERT INTO oauth_review_requests(id,user_id,client_id,state,expires_at_ms) VALUES(${material.choice.requestId},${handoff.user_id},${material.pending.client_id},'pending',${material.requestExpiresAt}) RETURNING 1`
  );
  yield* requireWrite(
    yield* sql`INSERT INTO oauth_connections(id,request_id,user_id,client_id,claimed_client_name,redirect_uri,resource,scopes_json,approved_at_ms,expires_at_ms,refresh_allowed,code_digest,code_challenge,code_expires_at_ms) VALUES(${material.connectionId},${material.choice.requestId},${handoff.user_id},${material.pending.client_id},${material.client.client_name},${material.pending.redirect_uri},${material.pending.resource},${material.scopesJson},${now},${material.expiresAt},${material.client.grant_types?.includes("refresh_token") === true ? 1 : 0},${material.digest},${material.pending.code_challenge},${material.codeExpires}) RETURNING 1`
  );

  const disclosure = yield* Schema.encodeEffect(Schema.fromJsonString(OAuthGrantDetails))({
    capabilities: material.choice.scopes,
    expiresAt: material.expiresAt,
    purpose: "Autorizar al cliente externo indicado para usar Fidy durante el intervalo aprobado.",
  });

  yield* requireWrite(
    yield* sql`INSERT INTO consent_history(record_type,id,connection_id,user_id,session_id,disclosure_json,occurred_at_ms) VALUES('oauth_grant',${newId()},${material.connectionId},${handoff.user_id},${null},json_object('revision','oauth-grant-2026-10','text',${disclosure}),${now}) RETURNING 1`
  );
  yield* requireWrite(
    yield* sql`UPDATE oauth_review_requests SET state='connected' WHERE id=${material.choice.requestId} AND user_id=${handoff.user_id} AND state='pending' RETURNING 1`
  );
  yield* stageNotice(
    handoff.user_id,
    Notice.cases.OAuthConnectionExpiring.make({
      connectionId: material.connectionId,
      expiresAt: material.expiresAt,
      reconnectPath: oauthResource,
    })
  );
});
