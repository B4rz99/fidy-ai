import { proofPolicy } from "../../browser-login/contract";
import { Hex } from "effect/encoding";
import { Clock, Data, DateTime, Effect, Option, Schema } from "effect";
import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { DisclosureSnapshot } from "../../../src/core/consent/contract";
import { webSignupDisclosure } from "../../../src/shell/consent/operations";
import { ProviderBrowserProof } from "../../../src/shell/provider-authentication/contract";
import { BrowserLoginPairingId } from "../../../src/core/browser-login/contract";
import {
  OAuthAuthorization,
  OAuthRegistration,
  OAuthReviewChoice,
  oauthIssuer,
} from "../../../src/shell/oauth-agents/contract";
import {
  isReviewedOAuthExpiration,
  requestedScopes,
} from "../../../src/core/oauth-agents/operations";
import { PATScopes } from "../../../src/core/tokens/contract";
import { withStoreCapacity } from "../../runtime/sqlite/operations";
import { registerWebUser } from "../../onboarding/operations";
import { registerUserLifetime } from "./registration";
import {
  FrozenBrowserHandoff,
  OAuthBootstrapGrant,
  bootstrapCancelUrl,
  bootstrapCompleteUrl,
  directoryName,
  handoffInspectUrl,
  reserveRecoveryUrl,
} from "../../directory/contract";
import { boundedJsonBody } from "../../http/operations";
import { digestVerifier, invalidProvider, unavailable } from "../../browser-login/operations";
import { newId } from "../../secret-material/operations";
import { recoveryCodeDigest, sampleRecoveryCode } from "../../recovery/operations";

const missingStatus = 404;

const isResponse = Schema.is(Schema.instanceOf(Response));

const ImportProof = Schema.Struct({
  ...ProviderBrowserProof.fields,
  id: Schema.String,
  oauth: Schema.optionalKey(OAuthBootstrapGrant),
});

const accepted = (): Response =>
  Response.json({ status: "approved" }, { headers: { "cache-control": "no-store" } });

type Handoff = typeof FrozenBrowserHandoff.Type;

const importHandoff = Effect.fn(function* (handoff: Handoff) {
  const sql = yield* SqliteClient;

  const evidence = yield* Schema.encodeEffect(Schema.fromJsonString(FrozenBrowserHandoff))({
    ...handoff,
    established: 0,
  });

  yield* sql`INSERT INTO browser_handoffs(id,pairing_id,user_id,ordinal,verifier_digest,expires_at_ms,wrong_attempts,last_poll_ms,minimum_poll_seconds,outcome,state,evidence_json) VALUES(${handoff.id},${handoff.pairing_id},${handoff.user_id},${handoff.ordinal},${handoff.verifier_digest},${handoff.pairing_expires_at_ms},${handoff.wrong_attempts},${handoff.last_poll_ms},${handoff.minimum_poll_seconds},'pending','pending_approval',${evidence}) ON CONFLICT(id) DO NOTHING`;
});

const checkHandoff = Effect.fn(function* (handoff: Handoff, digest: string, now: number) {
  const sql = yield* SqliteClient;

  const evidence = yield* Schema.encodeEffect(Schema.fromJsonString(FrozenBrowserHandoff))({
    ...handoff,
    established: 0,
  });

  const [raw] =
    yield* sql`SELECT outcome,verifier_digest=${digest} AS matches FROM browser_handoffs WHERE id=${handoff.id} AND pairing_id=${handoff.pairing_id} AND user_id=${handoff.user_id} AND ordinal=${handoff.ordinal} AND evidence_json=${evidence} AND expires_at_ms>${now} AND wrong_attempts<5 AND outcome<>'cancelled' AND NOT EXISTS(SELECT 1 FROM erasure_requests)`;

  if (raw === undefined || handoff.expires_at_ms <= now) return "invalid" as const;

  if (raw.matches !== 1) {
    yield* sql`UPDATE browser_handoffs SET wrong_attempts=wrong_attempts+1 WHERE id=${handoff.id} AND wrong_attempts<5`;

    return "invalid" as const;
  }

  return raw.outcome === "committed" ? ("committed" as const) : ("pending" as const);
});

class BootstrapCommitUnavailable extends Data.TaggedError("BootstrapCommitUnavailable") {}

const requireCreated = (
  outcome: "created" | "refused"
): Effect.Effect<void, BootstrapCommitUnavailable> =>
  outcome === "created" ? Effect.void : Effect.fail(new BootstrapCommitUnavailable());

const requireWrite = (
  rows: ReadonlyArray<unknown>
): Effect.Effect<void, BootstrapCommitUnavailable> =>
  rows.length === 1 ? Effect.void : Effect.fail(new BootstrapCommitUnavailable());

type Recovery = Readonly<{
  code: ReturnType<typeof sampleRecoveryCode>;
  recoveryDigest: Uint8Array;
  generation: number;
}>;

type Environment = Readonly<{
  DIRECTORY: Pick<DurableObjectNamespace, "getByName">;
  MAINTENANCE: Pick<DurableObjectNamespace, "getByName">;
}>;

const frozenOAuthMaterial = Effect.fn(function* (handoff: Handoff, input: typeof ImportProof.Type) {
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
  grant: typeof OAuthBootstrapGrant.Type;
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

const prepareOAuthCompletion = Effect.fn(function* (
  handoff: Handoff,
  input: typeof ImportProof.Type
) {
  const frozen = yield* frozenOAuthMaterial(handoff, input);

  if (Option.isNone(frozen)) return invalidProvider();

  const material = frozen.value;
  const scopes = requestedScopes(Option.fromUndefinedOr(material.pending.scope));
  const now = yield* Clock.currentTimeMillis;

  if (
    Option.isNone(scopes) ||
    !reviewedOAuthCompletion({ material, scopes: scopes.value, current: now })
  ) {
    return invalidProvider();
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

type OAuthCompletion = Exclude<Effect.Success<ReturnType<typeof prepareOAuthCompletion>>, Response>;

const establishUser = Effect.fn(function* (
  handoff: Handoff,
  now: number,
  { recoveryDigest, generation }: Recovery
) {
  const sql = yield* SqliteClient;

  const exact =
    yield* sql`SELECT 1 FROM browser_handoffs WHERE id=${handoff.id} AND recovery_generation=${generation} AND recovery_generation>0`;

  if (exact.length !== 1) return false;

  if (
    handoff.creation_attempt !== handoff.id ||
    handoff.established !== 0 ||
    handoff.intent !== "signup" ||
    handoff.disclosure === null ||
    handoff.accepted_at_ms === null
  ) {
    return false;
  }

  const disclosure = yield* Schema.decodeEffect(Schema.fromJsonString(DisclosureSnapshot))(
    handoff.disclosure
  );

  if (disclosure.revision !== webSignupDisclosure().revision) return false;
  yield* requireCreated(yield* registerWebUser(handoff.user_id, now));
  yield* requireWrite(
    yield* sql`INSERT INTO provider_credentials(issuer,subject,user_id,contact_email,established_at_ms) VALUES(${handoff.issuer},${handoff.subject},${handoff.user_id},${handoff.contact_email},${now}) RETURNING 1`
  );
  yield* requireWrite(
    yield* sql`INSERT INTO consent_history(id,user_id,record_type,occurred_at_ms,disclosure_json,disclosure_message_id,decision_message_id,decision_received_at_ms) VALUES(${handoff.id},${handoff.user_id},'processing_grant',${handoff.accepted_at_ms},${handoff.disclosure},${"web:" + handoff.id},${"web:" + handoff.id},${handoff.accepted_at_ms}) RETURNING 1`
  );
  yield* requireWrite(
    yield* sql`INSERT INTO backup_recovery_credentials(user_id,code_digest,created_at_ms,revision) VALUES(${handoff.user_id},${recoveryDigest},${now},1) RETURNING 1`
  );

  return true;
});

const establishOAuthUser = Effect.fn(function* (handoff: Handoff, now: number) {
  const sql = yield* SqliteClient;

  if (
    handoff.creation_attempt !== handoff.id ||
    handoff.established !== 0 ||
    handoff.intent !== "oauth" ||
    handoff.disclosure === null ||
    handoff.accepted_at_ms === null
  ) {
    return false;
  }

  const disclosure = yield* Schema.decodeEffect(Schema.fromJsonString(DisclosureSnapshot))(
    handoff.disclosure
  );

  if (disclosure.revision !== webSignupDisclosure().revision) return false;
  yield* requireCreated(yield* registerWebUser(handoff.user_id, now));
  yield* requireWrite(
    yield* sql`INSERT INTO provider_credentials(issuer,subject,user_id,contact_email,established_at_ms) VALUES(${handoff.issuer},${handoff.subject},${handoff.user_id},${handoff.contact_email},${now}) RETURNING 1`
  );
  yield* requireWrite(
    yield* sql`INSERT INTO consent_history(id,user_id,record_type,occurred_at_ms,disclosure_json,disclosure_message_id,decision_message_id,decision_received_at_ms) VALUES(${handoff.id},${handoff.user_id},'processing_grant',${handoff.accepted_at_ms},${handoff.disclosure},${"web:" + handoff.id},${"web:" + handoff.id},${handoff.accepted_at_ms}) RETURNING 1`
  );

  return true;
});

const OAuthGrantDetails = Schema.Struct({
  capabilities: PATScopes,
  expiresAt: Schema.Int,
  purpose: Schema.String,
});

const recordOAuthCompletion = Effect.fn(function* (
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
});

type OAuthCompletionOption = Option.Option<OAuthCompletion>;

type CompletionBody = Readonly<
  | { status: "connected"; connectionId: string; callback: string }
  | { status: "created"; backupRecoveryCode: string }
  | { status: "approved" }
>;

const completionResult = (
  created: boolean,
  recovery: Recovery,
  oauth: OAuthCompletionOption
): CompletionBody => {
  if (Option.isSome(oauth)) {
    return {
      status: "connected",
      connectionId: oauth.value.connectionId,
      callback: oauth.value.callback,
    };
  }

  return created
    ? { status: "created", backupRecoveryCode: recovery.code }
    : { status: "approved" };
};

type OwnerApproval = Readonly<{
  handoff: Handoff;
  now: number;
  recovery: Recovery;
  oauth: OAuthCompletionOption;
}>;

const establishOwner = Effect.fn(function* ({
  handoff,
  now,
  recovery,
  create,
}: Readonly<{
  handoff: Handoff;
  now: number;
  recovery: Recovery;
  create: boolean;
}>) {
  const sql = yield* SqliteClient;

  if (create) {
    return handoff.intent === "oauth"
      ? yield* establishOAuthUser(handoff, now)
      : yield* establishUser(handoff, now, recovery);
  }

  const [owner] =
    yield* sql`SELECT 1 FROM provider_credentials c JOIN users u ON u.id=c.user_id WHERE c.user_id=${handoff.user_id} AND c.issuer=${handoff.issuer} AND c.subject=${handoff.subject} AND u.lifetime_registered=1`;

  return owner !== undefined;
});

const approveOwner = Effect.fn(function* ({ handoff, now, recovery, oauth }: OwnerApproval) {
  const sql = yield* SqliteClient;

  if (handoff.intent === "oauth" && Option.isNone(oauth)) return invalidProvider();

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const [user] = yield* sql`SELECT id FROM users`;

      const established = yield* establishOwner({
        handoff,
        now,
        recovery,
        create: user === undefined,
      });

      if (!established) return invalidProvider();

      if (Option.isSome(oauth)) yield* recordOAuthCompletion(handoff, oauth.value, now);

      yield* sql`UPDATE browser_handoffs SET state='invalidated' WHERE ordinal<${handoff.ordinal} AND state='ready'`;
      yield* requireWrite(
        yield* sql`UPDATE browser_handoffs SET outcome='committed',state='ready' WHERE id=${handoff.id} RETURNING 1`
      );

      return Response.json(completionResult(user === undefined, recovery, oauth), {
        headers: { "cache-control": "no-store" },
      });
    })
  );
});

type Activation = Readonly<{
  handoff: Handoff;
  digest: string;
  recovery: Recovery;
  oauth: OAuthCompletionOption;
}>;

const activate = Effect.fn(function* ({ handoff, digest, recovery, oauth }: Activation) {
  const sql = yield* SqliteClient;
  const now = yield* Clock.currentTimeMillis;
  const proof = yield* checkHandoff(handoff, digest, now);

  if (proof === "invalid") return invalidProvider();

  if (proof === "committed") return accepted();

  const [later] =
    yield* sql`SELECT 1 FROM browser_handoffs WHERE state='ready' AND wrong_attempts<5 AND expires_at_ms>${now} AND ordinal>${handoff.ordinal} LIMIT 1`;

  if (later !== undefined) return invalidProvider();

  return yield* approveOwner({ handoff, now, recovery, oauth });
});

const signupRecoveryRequired = (handoff: Handoff): boolean =>
  handoff.id === handoff.creation_attempt &&
  handoff.established === 0 &&
  handoff.intent === "signup";

const reserveSignupRecovery = Effect.fn(function* ({
  handoff,
  digest,
  env,
  recoveryDigest,
}: Readonly<{
  handoff: Handoff;
  digest: string;
  env: Environment;
  recoveryDigest: Uint8Array;
}>) {
  const sql = yield* SqliteClient;

  if (!signupRecoveryRequired(handoff)) return 0;

  const [candidate] =
    yield* sql`UPDATE browser_handoffs SET recovery_generation=recovery_generation+1 WHERE id=${handoff.id} AND outcome='pending' RETURNING recovery_generation`;

  if (candidate === undefined) {
    const result = yield* checkHandoff(handoff, digest, yield* Clock.currentTimeMillis);

    return result === "committed" ? accepted() : invalidProvider();
  }

  const generation = yield* Schema.decodeUnknownEffect(Schema.Int)(candidate.recovery_generation);

  const body = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
    attempt: handoff.id,
    user: handoff.user_id,
    digest: Hex.encode(recoveryDigest),
    generation,
  });

  const registration = yield* Effect.tryPromise((signal) =>
    env.DIRECTORY.getByName(directoryName).fetch(reserveRecoveryUrl, {
      method: "POST",
      body,
      signal,
    })
  );

  return registration.ok ? generation : unavailable();
});

const freshSignup = (handoff: Handoff): boolean =>
  handoff.id === handoff.creation_attempt && handoff.established === 0;

const reserveAndActivate = Effect.fn(function* ({
  handoff,
  digest,
  env,
  input,
}: Readonly<{
  handoff: Handoff;
  digest: string;
  env: Environment;
  input: typeof ImportProof.Type;
}>) {
  if (freshSignup(handoff)) {
    yield* registerUserLifetime(env.MAINTENANCE, handoff.user_id);
  }

  const code = sampleRecoveryCode();
  const recoveryDigest = yield* Effect.tryPromise(() => recoveryCodeDigest(code));
  const generation = yield* reserveSignupRecovery({ handoff, digest, env, recoveryDigest });

  if (isResponse(generation)) return generation;

  const recovery = { code, recoveryDigest, generation };

  if (handoff.intent !== "oauth") {
    return yield* activate({ handoff, digest, recovery, oauth: Option.none() }).pipe(
      withStoreCapacity("growth")
    );
  }

  const prepared = yield* prepareOAuthCompletion(handoff, input);

  if (isResponse(prepared)) return prepared;

  return yield* activate({ handoff, digest, recovery, oauth: Option.some(prepared) }).pipe(
    withStoreCapacity("growth")
  );
});

const cancelHandoff = Effect.fn(function* (handoff: Handoff) {
  const sql = yield* SqliteClient;

  return yield* Effect.gen(function* () {
    yield* importHandoff(handoff);
    yield* sql`UPDATE browser_handoffs SET outcome='cancelled',state='invalidated' WHERE id=${handoff.id} AND outcome<>'committed' RETURNING id`;

    const [record] =
      yield* sql`SELECT outcome FROM browser_handoffs WHERE id=${handoff.id} AND user_id=${handoff.user_id}`;

    const outcome = yield* Schema.decodeUnknownEffect(Schema.Literals(["cancelled", "committed"]))(
      record?.outcome
    );

    return Response.json({ outcome });
  }).pipe(withStoreCapacity("required"));
});

const completeVerified = Effect.fn(function* (
  input: typeof ImportProof.Type,
  handoff: Handoff,
  { request, env }: Readonly<{ request: Request; env: Environment }>
) {
  const digest = yield* digestVerifier(input.privateVerifier);

  const proofState = yield* Effect.gen(function* () {
    const sql = yield* SqliteClient;

    if (
      (yield* sql`SELECT 1 FROM erasure_requests WHERE user_id=${handoff.user_id}`).length !== 0
    ) {
      return "invalid" as const;
    }

    yield* importHandoff(handoff);

    return yield* checkHandoff(handoff, digest, yield* Clock.currentTimeMillis);
  }).pipe(withStoreCapacity("required"));

  if (proofState === "invalid") return invalidProvider();

  if (request.url !== bootstrapCompleteUrl) {
    return Response.json({ status: "verified" }, { headers: { "cache-control": "no-store" } });
  }

  if (proofState === "committed") {
    if (handoff.intent === "oauth") {
      const prepared = yield* prepareOAuthCompletion(handoff, input);

      if (!isResponse(prepared)) {
        return Response.json(
          {
            status: "connected",
            connectionId: prepared.connectionId,
            callback: prepared.callback,
          },
          { headers: { "cache-control": "no-store" } }
        );
      }
    }

    return accepted();
  }

  return yield* reserveAndActivate({ handoff, digest, env, input });
});

const failedLookup = (status: number): Response =>
  status === missingStatus ? invalidProvider() : unavailable();

export const completeLocalBootstrap = Effect.fn(function* (
  request: Request,
  env: Environment,
  owns: (user: string) => boolean
) {
  const cancel = request.url === bootstrapCancelUrl;

  const proof = yield* boundedJsonBody({
    request,
    policy: proofPolicy,
    schema: cancel
      ? Schema.Struct({ pairingId: BrowserLoginPairingId, id: Schema.String })
      : ImportProof,
  });

  if (Option.isNone(proof)) return invalidProvider();
  const input = proof.value;

  const lookup = yield* Effect.tryPromise((signal) =>
    env.DIRECTORY.getByName(directoryName).fetch(handoffInspectUrl, {
      method: "POST",
      body: input.id,
      signal,
    })
  );

  if (!lookup.ok) return failedLookup(lookup.status);

  const handoff = yield* Schema.decodeUnknownEffect(FrozenBrowserHandoff)(
    yield* Effect.tryPromise(() => lookup.json())
  );

  if (!owns(handoff.user_id) || handoff.pairing_id !== input.pairingId) return invalidProvider();

  if (cancel) return yield* cancelHandoff(handoff);

  if (!Schema.is(ImportProof)(input)) return invalidProvider();

  return yield* completeVerified(input, handoff, { request, env });
});
