import { ConsentSubject } from "./consent-subject";
import type { OAuthConnectionId, OAuthExpirationReview } from "~/oauth-agents/model.pure";
import {
  type OAuthAuthorization,
  type OAuthConnected,
  type OAuthRegistration,
  type OAuthReviewChoice,
  oauthIssuer,
  oauthResource,
} from "~/oauth-agents/declarations";
import type { FreshSessionSubject } from "~/web-session/declarations";
import type { OwnedStatement } from "~/owner-write/declarations";
import { freshSessionConditions } from "~/web-session/operations";
import { grantOAuthConsent, protectConsentStatement } from "~/consent/operations";
import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Clock, DateTime, Effect, Option, Redacted, Schema } from "effect";
import { Hex } from "effect/encoding";
import { UserId } from "~/identity/model.pure";
import {
  isReviewedOAuthExpiration,
  oauthAuthorizationCodeExpiresAt,
} from "~/oauth-agents/decisions.pure";
import { PATScopes } from "~/tokens/model.pure";
import { Notice } from "~/notices/model.pure";
import { stageNotice } from "~/notices/operations";
import type { StoreAlarm } from "~/runtime/sqlite/sqlite-contract";
import { newId, newSecret, secretDigest } from "~/secret-material/secret-material";
import {
  ApprovalUnavailable,
  ApproverRefused,
  type OAuthApprovalRefusal,
  OAuthApprover,
  ProcessingConsentInactive,
  ReviewNotApprovable,
} from "~/oauth-agents/oauth-agents-contract";
import { ClaimedReview, type Directory, RoutedCode, register } from "./native-registration";

const approvalInput = (choice: OAuthReviewChoice, current: number): OAuthExpirationReview => ({
  current,
  reviewedAt: DateTime.toEpochMillis(choice.reviewedAt),
  expiresAt: DateTime.toEpochMillis(choice.expiresAt),
  lifetimeDays: choice.lifetimeDays,
});

const activeConsent = Effect.fnUntraced(function* (user: UserId) {
  const sql = yield* SqliteClient;

  const query = protectConsentStatement({
    subject: ConsentSubject.User({ userId: user }),
    requirement: "active",
    statement: { sql: "SELECT 1 WHERE 1=1", params: [] },
  });

  return (yield* sql.unsafe(query.sql, query.params)).length === 1;
});

const approverUser = (approver: OAuthApprover): UserId =>
  UserId.make(
    OAuthApprover.$match(approver, {
      SignedIn: ({ session }) => session.user_id,
      ProviderVerified: ({ verified }) => verified.user,
    })
  );

const admitApprover = Effect.fnUntraced(function* (approver: OAuthApprover, current: number) {
  const sql = yield* SqliteClient;

  return yield* OAuthApprover.$match(approver, {
    SignedIn: ({ session }) =>
      Effect.gen(function* () {
        const fresh = freshSessionConditions({ session, current });
        const rows = yield* sql.unsafe(`SELECT 1 WHERE ${fresh.sql}`, fresh.params);

        if (rows.length !== 1) return yield* new ApproverRefused();
      }),
    ProviderVerified: ({ verified }) => verified.admit,
  });
});

const ExistingConnection = Schema.Struct({
  code_consumed_at_ms: Schema.NullOr(Schema.Int),
  code_generation: Schema.Int,
});

const LocalReview = Schema.Struct({
  user_id: UserId,
  state: Schema.Literals(["pending", "connected", "cancelled"]),
  expires_at_ms: Schema.Int,
});

type WriteInput = Readonly<{
  user: UserId;
  approver: OAuthApprover;
  choice: OAuthReviewChoice;
  claimed: typeof ClaimedReview.Type;
  connectionId: typeof ClaimedReview.Type.connection_id;
  generation: number;
  digest: Uint8Array;
  codeExpires: number;
}>;

type ConnectionInput = WriteInput &
  Readonly<{
    scopesJson: string;
    expiresAt: number;
    current: number;
  }>;

const rotationGuard = `WHERE oauth_connections.user_id=excluded.user_id
      AND oauth_connections.client_id=excluded.client_id
      AND oauth_connections.claimed_client_name=excluded.claimed_client_name
      AND oauth_connections.redirect_uri=excluded.redirect_uri
      AND oauth_connections.resource=excluded.resource
      AND oauth_connections.scopes_json=excluded.scopes_json
      AND oauth_connections.expires_at_ms=excluded.expires_at_ms
      AND oauth_connections.refresh_allowed=excluded.refresh_allowed
      AND oauth_connections.code_challenge=excluded.code_challenge
      AND oauth_connections.code_consumed_at_ms IS NULL
      AND oauth_connections.code_generation<excluded.code_generation`;

const connectionValues = ({
  user,
  choice,
  claimed,
  connectionId,
  generation,
  scopesJson,
  expiresAt,
  digest,
  codeExpires,
  current,
}: ConnectionInput): OwnedStatement => {
  const refreshAllowed =
    claimed.metadata_json.grant_types?.includes("refresh_token") === true ? 1 : 0;

  return protectConsentStatement({
    subject: ConsentSubject.User({ userId: user }),
    requirement: "active",
    statement: {
      sql: "SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE 1=1",
      params: [
        connectionId,
        choice.requestId,
        user,
        claimed.request_json.client_id,
        claimed.metadata_json.client_name,
        claimed.request_json.redirect_uri,
        claimed.request_json.resource,
        scopesJson,
        current,
        expiresAt,
        refreshAllowed,
        digest,
        claimed.request_json.code_challenge,
        codeExpires,
        generation,
      ],
    },
  });
};

const upsertConnection = (input: ConnectionInput): OwnedStatement => {
  const insertion = connectionValues(input);

  return protectConsentStatement({
    subject: ConsentSubject.User({ userId: input.user }),
    requirement: "active",
    statement: {
      sql: `INSERT INTO oauth_connections (id,request_id,user_id,client_id,claimed_client_name,redirect_uri,resource,scopes_json,approved_at_ms,expires_at_ms,refresh_allowed,code_digest,code_challenge,code_expires_at_ms,code_generation)
      ${insertion.sql}
      ON CONFLICT(request_id) DO UPDATE SET
        code_digest=excluded.code_digest,
        code_challenge=excluded.code_challenge,
        code_expires_at_ms=excluded.code_expires_at_ms,
        code_generation=excluded.code_generation
      ${rotationGuard}`,
      params: insertion.params,
    },
  });
};

const readApprovableReview = Effect.fnUntraced(function* (input: WriteInput, current: number) {
  const sql = yield* SqliteClient;

  yield* sql`INSERT INTO oauth_review_requests(id,client_id,user_id,state,expires_at_ms) VALUES(${input.choice.requestId},${input.claimed.request_json.client_id},${input.user},'pending',${input.claimed.expires_at_ms}) ON CONFLICT(id) DO NOTHING`;

  const [review] =
    yield* sql`SELECT user_id,state,expires_at_ms FROM oauth_review_requests WHERE id=${input.choice.requestId}`;

  if (review === undefined) return yield* new ApprovalUnavailable();
  const localReview = yield* Schema.decodeUnknownEffect(LocalReview)(review);

  if (localReview.user_id !== input.user) {
    return yield* new ReviewNotApprovable({ reason: "claimed" });
  }

  if (localReview.state === "cancelled") {
    return yield* new ReviewNotApprovable({ reason: "cancelled" });
  }

  if (localReview.expires_at_ms <= current) {
    return yield* new ReviewNotApprovable({ reason: "expired" });
  }
});

const classifyUnwritten = Effect.fnUntraced(function* (input: WriteInput) {
  const sql = yield* SqliteClient;

  if (!(yield* activeConsent(input.user))) {
    return yield* new ProcessingConsentInactive();
  }

  const [existingRow] =
    yield* sql`SELECT code_consumed_at_ms,code_generation FROM oauth_connections WHERE request_id=${input.choice.requestId}`;

  if (existingRow === undefined) return yield* new ApprovalUnavailable();
  const existing = yield* Schema.decodeUnknownEffect(ExistingConnection)(existingRow);

  if (existing.code_consumed_at_ms !== null) {
    return yield* new ReviewNotApprovable({ reason: "exchanged" });
  }

  if (existing.code_generation >= input.generation) {
    return yield* new ApprovalUnavailable();
  }

  return yield* new ReviewNotApprovable({ reason: "choice" });
});

const evidenceSession = (input: WriteInput): { id: string; user_id: string } =>
  OAuthApprover.$match(input.approver, {
    SignedIn: ({ session }) => session,
    ProviderVerified: ({ verified }) => ({
      id: "provider-verified",
      user_id: verified.user,
    }),
  });

const insertFirstGrant = Effect.fnUntraced(function* (
  input: WriteInput,
  expiresAt: number,
  current: number
) {
  const sql = yield* SqliteClient;

  const evidence = grantOAuthConsent({
    id: newId(),
    connectionId: input.connectionId,
    session: evidenceSession(input),
    current,
    scopes: input.choice.scopes,
    expiresAt,
  });

  if ((yield* sql.unsafe(evidence.sql + " RETURNING id", evidence.params)).length !== 1) {
    return yield* new ApprovalUnavailable();
  }
});

const writeApprovalTransaction = Effect.fnUntraced(function* (input: WriteInput) {
  const sql = yield* SqliteClient;
  const current = yield* Clock.currentTimeMillis;
  const expiresAt = DateTime.toEpochMillis(input.choice.expiresAt);

  if (!isReviewedOAuthExpiration(approvalInput(input.choice, current))) {
    return yield* new ReviewNotApprovable({ reason: "choice" });
  }

  yield* readApprovableReview(input, current);
  yield* admitApprover(input.approver, current);

  const [prior] =
    yield* sql`SELECT id FROM oauth_connections WHERE request_id=${input.choice.requestId}`;

  const scopesJson = yield* Schema.encodeEffect(Schema.fromJsonString(PATScopes))(
    input.choice.scopes
  );

  const insert = upsertConnection({ ...input, scopesJson, expiresAt, current });
  const written = yield* sql.unsafe(insert.sql + " RETURNING id", insert.params);

  if (written.length !== 1) return yield* classifyUnwritten(input);

  if (prior === undefined) {
    yield* insertFirstGrant(input, expiresAt, current);
    yield* stageNotice(
      input.user,
      Notice.cases.OAuthConnectionExpiring.make({
        connectionId: input.connectionId,
        expiresAt,
        reconnectPath: oauthResource,
      })
    );
  }

  const connected =
    yield* sql`UPDATE oauth_review_requests SET state='connected' WHERE id=${input.choice.requestId} AND user_id=${input.user} RETURNING id`;

  if (connected.length !== 1) return yield* new ApprovalUnavailable();
});

const writeApproval = Effect.fnUntraced(function* (input: WriteInput) {
  const sql = yield* SqliteClient;

  yield* sql.withTransaction(writeApprovalTransaction(input));
});

type ApprovalInput = Readonly<{
  choice: OAuthReviewChoice;
  approver: OAuthApprover;
  directory: Directory;
}>;

const claimReview = Effect.fnUntraced(function* (input: ApprovalInput, user: UserId) {
  const claimed = yield* register(
    input.directory,
    {
      action: "claim",
      user,
      requestId: input.choice.requestId,
      scopes: input.choice.scopes,
    },
    ClaimedReview
  );

  if (Option.isNone(claimed)) {
    return yield* new ReviewNotApprovable({ reason: "claimed" });
  }

  return claimed.value;
});

const routeApprovalCode = Effect.fnUntraced(function* (input: ApprovalInput, user: UserId) {
  const code = yield* newSecret;
  const digest = yield* secretDigest({ purpose: "oauth-code", value: code });
  const codeExpires = oauthAuthorizationCodeExpiresAt(yield* Clock.currentTimeMillis);

  const routed = yield* register(
    input.directory,
    {
      action: "routeCode",
      user,
      requestId: input.choice.requestId,
      digest: Hex.encode(digest),
      expires: codeExpires,
    },
    RoutedCode
  );

  if (Option.isNone(routed)) {
    return yield* new ReviewNotApprovable({ reason: "expired" });
  }

  return { code, digest, codeExpires, routed: routed.value };
});

const approvalCallback = (
  claimed: typeof ClaimedReview.Type,
  code: Redacted.Redacted<string>
): string => {
  const callback = new URL(claimed.request_json.redirect_uri);
  callback.searchParams.set("code", Redacted.value(code));
  callback.searchParams.set("iss", oauthIssuer);

  if (claimed.request_json.state !== undefined) {
    callback.searchParams.set("state", claimed.request_json.state);
  }

  return callback.href;
};

const approveOAuthReviewInternal = Effect.fn(function* (input: ApprovalInput) {
  const initial = yield* Clock.currentTimeMillis;

  if (!isReviewedOAuthExpiration(approvalInput(input.choice, initial))) {
    return yield* new ReviewNotApprovable({ reason: "choice" });
  }

  const user = approverUser(input.approver);

  const creates = OAuthApprover.$match(input.approver, {
    SignedIn: () => false,
    ProviderVerified: ({ verified }) => verified.creates,
  });

  if (!creates && !(yield* activeConsent(user))) {
    return yield* new ProcessingConsentInactive();
  }

  const claimed = yield* claimReview(input, user);
  const routedCode = yield* routeApprovalCode(input, user);

  yield* writeApproval({
    user,
    approver: input.approver,
    choice: input.choice,
    claimed,
    connectionId: routedCode.routed.connection_id,
    generation: routedCode.routed.generation,
    digest: routedCode.digest,
    codeExpires: routedCode.codeExpires,
  });

  yield* register(
    input.directory,
    { action: "finish", user, requestId: input.choice.requestId },
    Schema.Boolean
  ).pipe(Effect.tapError(Effect.logDebug), Effect.ignore);

  return {
    connectionId: routedCode.routed.connection_id,
    callback: approvalCallback(claimed, routedCode.code),
  };
});

export const approveOAuthReview = (
  input: ApprovalInput
): Effect.Effect<typeof OAuthConnected.Type, OAuthApprovalRefusal, SqliteClient | StoreAlarm> =>
  approveOAuthReviewInternal(input).pipe(
    Effect.catchTags({
      BootstrapUnavailable: () => Effect.fail(new ApprovalUnavailable()),
      PlatformError: () => Effect.fail(new ApprovalUnavailable()),
      SchemaError: () => Effect.fail(new ApprovalUnavailable()),
      SqlError: () => Effect.fail(new ApprovalUnavailable()),
      UnknownError: () => Effect.fail(new ApprovalUnavailable()),
    })
  );
