import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Clock, DateTime, Effect, Option, Redacted, Schema } from "effect";
import { Hex } from "effect/encoding";
import { OAuthConnectionId } from "~/oauth-agents/model.pure";
import { UserId } from "~/identity/model.pure";
import {
  isReviewedOAuthExpiration,
  oauthAuthorizationCodeExpiresAt,
  requestedScopes,
} from "~/oauth-agents/decisions.pure";
import { grantOAuthConsent } from "~/consent/operations";
import { OAuthConnected, oauthIssuer, oauthPaths } from "~/oauth-agents/declarations";
import { PATScopes } from "~/tokens/model.pure";
import {
  boundSecuritySessionLookup,
  boundSessionLookup,
  readBoundWebSessionProof,
  resolveBoundCanonicalWebSession,
} from "~/web-session/web-session";
import { newId, newSecret, secretDigest } from "~/secret-material/secret-material";
import { withStoreCapacity } from "~/runtime/sqlite/sqlite";
import {
  BootstrapUnavailable,
  OAuthApprover,
  type ProveProviderApproval,
} from "~/oauth-agents/oauth-agents-contract";
import { projectReview, readReference } from "./review";
import { approveOAuthReview } from "./approval";
import { decodePayload, invalidRequest, isResponse } from "./bootstrap";
import { oauthResponse } from "./response";
import { type Directory, FrozenReview, register } from "./native-registration";
import { admitUserOAuth } from "./native-admission";
import { RoutedOAuthApproval, oauthProviderApprovalUrl } from "~/directory/directory-contract";

type Proof = Awaited<ReturnType<typeof readBoundWebSessionProof>>;

export const oauthSession = Effect.fn(function* ({
  proof,
  owns,
  fresh,
  requireConsent,
}: {
  proof: Proof;
  owns: (id: string) => boolean;
  fresh: boolean;
  requireConsent: boolean;
}) {
  if (Option.isNone(proof)) return Option.none<{ id: string; user_id: UserId }>();
  const sql = yield* SqliteClient;
  const current = yield* Clock.currentTimeMillis;

  const lookup = (requireConsent ? boundSessionLookup : boundSecuritySessionLookup)({
    ...proof.value,
    current,
  });

  const [row] = yield* sql.unsafe(
    lookup.statement.sql +
      " AND NOT EXISTS(SELECT 1 FROM erasure_requests WHERE user_id=web_sessions.user_id)" +
      (fresh ? " AND fresh_until_ms>?" : ""),
    fresh ? [...lookup.statement.params, current] : lookup.statement.params
  );

  const session = resolveBoundCanonicalWebSession({ lookup, row });

  if (Option.isNone(session) || !owns(session.value.userId)) {
    return Option.none<{ id: string; user_id: UserId }>();
  }

  return Option.some({
    id: session.value.id,
    user_id: yield* Schema.decodeEffect(UserId)(session.value.userId),
  });
});

const denied = (): Response => oauthResponse({ body: { error: "unauthenticated" }, status: 401 });

type BrowserInput = {
  request: Request;
  directory: Directory;
  owns: (id: string) => boolean;
  origin: string;
  proveProvider: ProveProviderApproval;
};

const connectProviderApproval = Effect.fn(function* (input: BrowserInput) {
  const approval = yield* decodePayload({
    request: input.request,
    schema: RoutedOAuthApproval,
    onExcessProperty: "error",
  });

  const verified = yield* input.proveProvider({
    handoff: approval.handoff,
    pairing: approval.provider,
    requestId: approval.choice.requestId,
  });

  const connected = yield* approveOAuthReview({
    choice: approval.choice,
    approver: OAuthApprover.ProviderVerified({ verified }),
    directory: input.directory,
  });

  return oauthResponse({
    body: yield* Schema.encodeEffect(OAuthConnected)(connected),
    status: 200,
  });
});

const providerApprovalRefusals = {
  ReviewNotApprovable: () => Effect.succeed(invalidRequest()),
  ProcessingConsentInactive: () =>
    Effect.succeed(oauthResponse({ body: { error: "consent_withdrawn" }, status: 400 })),
  ApproverRefused: () => Effect.succeed(invalidRequest()),
  ApprovalUnavailable: () =>
    Effect.succeed(oauthResponse({ body: { error: "temporarily_unavailable" }, status: 503 })),
} as const;

type ReadReference = Effect.Success<ReturnType<typeof readReference>>;

type ReviewReference =
  | Exclude<ReadReference, { readonly choice: unknown }>
  | Extract<ReadReference, { readonly choice: unknown }>["choice"];

type BrowserContextInput = Readonly<{
  input: BrowserInput;
  url: URL;
  choice: ReviewReference;
}>;

const anonymousReviewContext = Effect.fn(function* ({ input, url, choice }: BrowserContextInput) {
  const frozen = yield* register(
    input.directory,
    { action: "inspect", requestId: choice.requestId },
    FrozenReview
  );

  if (Option.isNone(frozen)) return invalidRequest();
  const { request_json: pending, metadata_json: client, expires_at_ms: deadline } = frozen.value;
  const scopes = requestedScopes(Option.fromUndefinedOr(pending.scope));

  if (Option.isNone(scopes)) return invalidRequest();

  return {
    url,
    choice,
    user: undefined,
    session: undefined,
    visitor: "unknown" as const,
    active: Effect.succeed(true),
    finish: Effect.void,
    scopes: scopes.value,
    client,
    pending,
    deadline,
  };
});

const signedInReviewContext = Effect.fn(function* ({
  input,
  url,
  choice,
  proof,
  session,
}: BrowserContextInput &
  Readonly<{
    proof: Proof;
    session: Readonly<{ id: string; user_id: UserId }>;
  }>) {
  const user = session.user_id;

  const frozen = yield* register(
    input.directory,
    { action: "bind", user, requestId: choice.requestId },
    FrozenReview
  );

  if (Option.isNone(frozen)) return invalidRequest();
  const { request_json: pending, metadata_json: client, expires_at_ms: deadline } = frozen.value;

  const finish = register(
    input.directory,
    { action: "finish", user, requestId: choice.requestId },
    Schema.Boolean
  ).pipe(Effect.tapError(Effect.logDebug), Effect.ignore);

  const scopes = requestedScopes(Option.fromUndefinedOr(pending.scope));

  if (Option.isNone(scopes)) return invalidRequest();
  const active = activeReview({ proof, owns: input.owns, user, deadline, choice, pending });

  return {
    url,
    choice,
    user,
    session,
    visitor: "signed-in-user" as const,
    active,
    finish,
    scopes: scopes.value,
    client,
    pending,
    deadline,
  };
});

const publiclyReviewable = (request: Request, url: URL, anonymous: boolean): boolean =>
  request.method === "GET" && url.pathname === oauthPaths.review && anonymous;

const readUniqueChoice = Effect.fn(function* (request: Request, query: URLSearchParams) {
  if (new Set(query.keys()).size !== Array.from(query.keys()).length) return invalidRequest();
  const reference = yield* readReference(request);

  if ("choice" in reference && reference.provider !== undefined) return invalidRequest();

  const choice: ReviewReference = "choice" in reference ? reference.choice : reference;

  return choice;
});

type BrowserSession = Readonly<{ id: string; user_id: UserId }>;

type ConnectContext = Readonly<{
  url: URL;
  choice: ReviewReference;
  user: UserId;
  session: BrowserSession;
}>;

const connectContext = (
  url: URL,
  choice: ReviewReference,
  session: BrowserSession
): ConnectContext => ({
  url,
  choice,
  user: session.user_id,
  session,
});

const admitBrowser = Effect.fn(function* () {
  if (!(yield* admitUserOAuth.pipe(withStoreCapacity("growth")))) {
    return oauthResponse({ body: { error: "slow_down" }, status: 429 });
  }

  return true;
});

const connectBrowserContext = (
  url: URL,
  choice: ReviewReference,
  session: Option.Option<BrowserSession>
): Option.Option<Response | ReturnType<typeof connectContext>> => {
  if (url.pathname !== oauthPaths.connect) return Option.none();

  if (Option.isNone(session)) return Option.some(denied());

  return Option.some(connectContext(url, choice, session.value));
};

const prepareBrowser = Effect.fn(function* (input: BrowserInput) {
  if (input.request.headers.get("origin") !== input.origin) {
    return oauthResponse({ body: { error: "forbidden_origin" }, status: 403 });
  }

  const proof = yield* Effect.tryPromise(() => readBoundWebSessionProof(input.request));
  const url = new URL(input.request.url);

  const session = yield* oauthSession({
    proof,
    owns: input.owns,
    fresh: true,
    requireConsent: url.pathname !== oauthPaths.connect,
  });

  const publicReview = publiclyReviewable(input.request, url, Option.isNone(session));

  if (Option.isNone(session) && !publicReview) return denied();

  const capacity = yield* admitBrowser();

  if (capacity !== true) return capacity;
  const choice = yield* readUniqueChoice(input.request, url.searchParams);

  if (isResponse(choice)) return choice;

  const connected = connectBrowserContext(url, choice, session);

  if (Option.isSome(connected)) return connected.value;

  if (Option.isNone(session)) {
    return yield* anonymousReviewContext({ input, url, choice });
  }

  return yield* signedInReviewContext({ input, url, choice, proof, session: session.value });
});

const activeReview = Effect.fn(function* ({
  proof,
  owns,
  user,
  deadline,
  choice,
  pending,
}: {
  proof: Proof;
  owns: BrowserInput["owns"];
  user: UserId;
  deadline: number;
  choice: ReviewReference;
  pending: (typeof FrozenReview.Type)["request_json"];
}) {
  const sql = yield* SqliteClient;
  const current = yield* Clock.currentTimeMillis;

  const live = yield* oauthSession({
    proof,
    owns,
    fresh: true,
    requireConsent: true,
  });

  if (Option.isNone(live) || live.value.user_id !== user || deadline <= current) return false;
  yield* sql`INSERT INTO oauth_review_requests(id,client_id,user_id,state,expires_at_ms) VALUES(${choice.requestId},${pending.client_id},${user},'pending',${deadline}) ON CONFLICT(id) DO NOTHING`;

  return (
    (yield* sql`SELECT 1 FROM oauth_review_requests WHERE id=${choice.requestId} AND user_id=${user} AND state='pending' AND expires_at_ms>${current}`)
      .length === 1
  );
});

type BrowserContext = Exclude<Effect.Success<ReturnType<typeof prepareBrowser>>, Response>;

type ReviewContext = Extract<BrowserContext, { readonly client: unknown }>;

const inspectReview = Effect.fn(function* ({
  url,
  choice,
  active,
  finish,
  pending,
  client,
  deadline,
  scopes,
  visitor,
}: ReviewContext) {
  const sql = yield* SqliteClient;

  return yield* Effect.gen(function* () {
    if (!(yield* active)) return invalidRequest();

    if (url.pathname === oauthPaths.cancel) {
      yield* sql`UPDATE oauth_review_requests SET state='cancelled' WHERE id=${choice.requestId}`;

      return oauthResponse({ body: { cancelled: true }, status: 200 });
    }

    return yield* projectReview({
      row: {
        request_json: yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(pending),
        metadata_json: yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(client),
        expires_at_ms: DateTime.makeUnsafe(deadline),
      },
      requestId: choice.requestId,
      scopes,
      current: yield* Clock.currentTimeMillis,
      visitor,
    });
  }).pipe(
    withStoreCapacity("growth"),
    Effect.tap((response) =>
      url.pathname === oauthPaths.cancel && response.ok ? finish : Effect.void
    )
  );
});

type ApprovedChoice = Extract<ReviewContext["choice"], { scopes: unknown }>;

const connectReview = Effect.fn(function* (
  session: Readonly<{ id: string; user_id: UserId }>,
  choice: ApprovedChoice,
  directory: Directory
) {
  const connected = yield* approveOAuthReview({
    choice,
    approver: OAuthApprover.SignedIn({ session }),
    directory,
  }).pipe(
    Effect.catchTags({
      ReviewNotApprovable: () => Effect.succeed(invalidRequest()),
      ProcessingConsentInactive: () =>
        Effect.succeed(oauthResponse({ body: { error: "consent_withdrawn" }, status: 400 })),
      ApproverRefused: () => Effect.succeed(denied()),
      ApprovalUnavailable: () =>
        Effect.succeed(oauthResponse({ body: { error: "temporarily_unavailable" }, status: 503 })),
    })
  );

  if (isResponse(connected)) return connected;

  return oauthResponse({
    body: yield* Schema.encodeEffect(OAuthConnected)(connected),
    status: 200,
  });
});

const connectBrowserReview = Effect.fn(function* (
  context: Exclude<Effect.Success<ReturnType<typeof prepareBrowser>>, Response>,
  directory: Directory
) {
  const { choice } = context;

  if (!("scopes" in choice)) return invalidRequest();

  const session = context.session,
    user = context.user;

  if (session === undefined || user === undefined) return invalidRequest();

  return yield* connectReview(session, choice, directory);
});

export const nativeOAuthBrowser = Effect.fn(
  function* (input: BrowserInput) {
    if (input.request.url === oauthProviderApprovalUrl) {
      return yield* connectProviderApproval(input).pipe(Effect.catchTags(providerApprovalRefusals));
    }

    const context = yield* prepareBrowser(input);

    if (isResponse(context)) return context;

    if (context.url.pathname === oauthPaths.review || context.url.pathname === oauthPaths.cancel) {
      if (!("client" in context)) return invalidRequest();

      return yield* inspectReview(context);
    }

    return yield* connectBrowserReview(context, input.directory);
  },
  Effect.tapError(Effect.logDebug),
  Effect.catchTags({
    BootstrapInvalid: () => Effect.succeed(invalidRequest()),
    SchemaError: () => Effect.succeed(invalidRequest()),
  }),
  Effect.tapCause(Effect.logDebug),
  Effect.catchCause(() =>
    Effect.succeed(oauthResponse({ body: { error: "temporarily_unavailable" }, status: 503 }))
  )
);
