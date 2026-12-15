import { forwardAccess } from "./native-access";
import { forwardToken } from "./native-token";
import type { UserStoreBindings } from "~/directory/directory-contract";
import {
  BootstrapUnavailable,
  oauthClientIdleMs,
  oauthClientUnusedMs,
} from "~/oauth-agents/oauth-agents-contract";
import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Clock, DateTime, Effect, Option, Predicate, Schema } from "effect";
import {
  OAuthApproval,
  OAuthAuthorization,
  OAuthRegistration,
  OAuthSource,
  oauthPaths,
} from "~/oauth-agents/declarations";
import { withStoreCapacity } from "~/runtime/sqlite/sqlite";
import { newId } from "~/secret-material/secret-material";
import {
  attemptLifetimeMs,
  invalidRequest,
  registerWithStore,
  registeredRedirect,
} from "./bootstrap";
import { oauthResponse } from "./response";
import { discoveryResponse } from "./discovery";
import { requestedScopes } from "~/oauth-agents/decisions.pure";
import type { StoreCapacity } from "~/runtime/sqlite/sqlite-contract";
import type * as Sql from "effect/sql/SqlClient";
import { sessionCookie } from "~/web-session/web-session";
import { projectReview } from "./review";
import { FrozenReview } from "./native-registration";

const maximumBootstrapBytes = 16_384;

const minute = 60_000,
  leaseMs = 10_000;

const limits = {
  source: 60,
  bootstrapGlobal: 300,
  credentialGlobal: 300,
  registrationSource: 10,
  registrationGlobal: 100,
  concurrent: 32,
  concurrentSource: 8,
} as const;

type Flow = "bootstrap" | "credentialed";

const flowWindow = (flow: Flow): Readonly<{ key: string; limit: number }> =>
  flow === "bootstrap"
    ? { key: "oauth/global/bootstrap", limit: limits.bootstrapGlobal }
    : { key: "oauth/global/credentialed", limit: limits.credentialGlobal };

const begin = Effect.fn(function* (source: string, flow: Flow, registration: boolean) {
  const sql = yield* SqliteClient;

  return yield* Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    yield* sql`DELETE FROM oauth_leases WHERE expires_at_ms<=${now}`;
    const leases = yield* sql`SELECT 1 FROM oauth_leases LIMIT 1 OFFSET ${limits.concurrent - 1}`;

    if (leases.length !== 0) return Option.none<string>();

    const sourceLeases =
      yield* sql`SELECT 1 FROM oauth_leases WHERE source=${source} LIMIT 1 OFFSET ${
        limits.concurrentSource - 1
      }`;

    if (sourceLeases.length !== 0) return Option.none<string>();

    const windows = [{ key: "oauth/source/" + source, limit: limits.source }, flowWindow(flow)];

    if (registration) {
      windows.push({ key: "oauth/reg/" + source, limit: limits.registrationSource });
      windows.push({ key: "oauth/registration", limit: limits.registrationGlobal });
    }

    const saturated = yield* Effect.forEach(
      windows,
      ({ key, limit }) =>
        sql`SELECT 1 FROM bootstrap_admissions WHERE scope=${key} AND expires_at_ms>${now} LIMIT 1 OFFSET ${limit - 1}`
    );

    if (saturated.some((full) => full.length !== 0)) return Option.none<string>();

    yield* Effect.forEach(
      windows,
      ({ key }) =>
        sql`INSERT INTO bootstrap_admissions(scope,expires_at_ms) VALUES(${key},${now + minute})`,
      { discard: true }
    );

    const id = newId();
    yield* sql`INSERT INTO oauth_leases(id,expires_at_ms,source) VALUES(${id},${now + leaseMs},${source})`;

    return Option.some(id);
  }).pipe(withStoreCapacity("required"));
});

const authorize = Effect.fn(function* (request: Request, source: string, browserOrigin: string) {
  const sql = yield* SqliteClient;
  const query = new URL(request.url).searchParams;

  if (new Set(query.keys()).size !== Array.from(query.keys()).length) return invalidRequest();

  const decoded = Schema.decodeUnknownOption(OAuthAuthorization, { onExcessProperty: "error" })(
    Object.fromEntries(query)
  );

  if (
    Option.isNone(decoded) ||
    Option.isNone(requestedScopes(Option.fromUndefinedOr(decoded.value.scope)))
  ) {
    return invalidRequest();
  }

  const attempt = decoded.value;

  return yield* Effect.gen(function* () {
    const current = yield* Clock.currentTimeMillis;

    const [row] =
      yield* sql`SELECT metadata_json FROM oauth_public_clients WHERE id=${attempt.client_id} AND last_used_at_ms>${current - oauthClientIdleMs}`;

    if (row === undefined) return invalidRequest();

    const { metadata_json: client } = yield* Schema.decodeUnknownEffect(
      Schema.Struct({ metadata_json: Schema.fromJsonString(OAuthRegistration) })
    )(row);

    if (
      !client.redirect_uris.some((uri) =>
        registeredRedirect({ registered: uri, requested: attempt.redirect_uri })
      )
    ) {
      return invalidRequest();
    }

    const encoded = yield* Schema.encodeEffect(Schema.fromJsonString(OAuthAuthorization))(attempt);
    const id = newId();

    const inserted =
      yield* sql`INSERT INTO oauth_review_requests(id,client_id,request_json,source_digest,created_at_ms,expires_at_ms) VALUES(${id},${attempt.client_id},${encoded},${source},${current},${current + attemptLifetimeMs}) RETURNING id`;

    if (inserted.length !== 1) return yield* new BootstrapUnavailable({ cause: Option.none() });
    yield* sql`UPDATE oauth_public_clients SET last_used_at_ms=${current} WHERE id=${attempt.client_id}`;

    return new Response(null, {
      status: 302,
      headers: {
        location: browserOrigin + "/oauth/review/" + id,
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
      },
    });
  }).pipe(withStoreCapacity("growth"));
});

const clientEvictionPage = 32;

const evictAbandonedClients = Effect.fn(function* (current: number) {
  const sql = yield* SqliteClient;

  yield* sql`DELETE FROM oauth_public_clients WHERE id IN(
    SELECT id FROM oauth_public_clients
    WHERE last_used_at_ms<=${current - oauthClientIdleMs}
      OR (last_used_at_ms=created_at_ms AND created_at_ms<=${current - oauthClientUnusedMs})
    ORDER BY last_used_at_ms LIMIT ${clientEvictionPage})`;
});

const registerPublic = Effect.fn(function* (request: Request) {
  const sql = yield* SqliteClient;
  const current = yield* Clock.currentTimeMillis;

  return yield* registerWithStore({
    request,
    current,
    persist: (id, encoded) =>
      Effect.gen(function* () {
        yield* evictAbandonedClients(current);

        return yield* sql`INSERT INTO oauth_public_clients VALUES(${id},${encoded},${current},${current}) RETURNING id`.pipe(
          Effect.flatMap((rows) =>
            rows.length === 1
              ? Effect.void
              : Effect.fail(new BootstrapUnavailable({ cause: Option.none() }))
          ),
          Effect.mapError((cause) => new BootstrapUnavailable({ cause: Option.some(cause) }))
        );
      }).pipe(
        withStoreCapacity("growth"),
        Effect.mapError((cause) =>
          Predicate.isTagged(cause, "BootstrapUnavailable")
            ? cause
            : new BootstrapUnavailable({ cause: Option.some(cause) })
        )
      ),
  });
});

const flowForPath = (path: string): Flow =>
  path === oauthPaths.token || path === oauthPaths.mcp || path.startsWith("/web/oauth/")
    ? "credentialed"
    : "bootstrap";

const anonymousReviewRequest = (path: string, request: Request): boolean =>
  path === oauthPaths.review && request.method === "GET" && Option.isNone(sessionCookie(request));

type ConnectProviderRoute = (
  approval: OAuthApproval
) => Effect.Effect<Response, never, SqliteClient | StoreCapacity | Sql.SqlClient>;

const connectProviderApprovalRequest = Effect.fn(function* (
  request: Request,
  routeConnectProvider: ConnectProviderRoute
) {
  const body = yield* Effect.option(Effect.tryPromise(() => request.clone().json()));

  if (Option.isNone(body)) return undefined;

  const probed = Schema.decodeUnknownOption(
    Schema.Struct({ provider: Schema.optionalKey(Schema.Unknown) })
  )(body.value);

  if (Option.isNone(probed) || probed.value.provider === undefined) return undefined;

  const approval = Schema.decodeUnknownOption(OAuthApproval, { onExcessProperty: "error" })(
    body.value
  );

  if (Option.isNone(approval)) return invalidRequest();

  return yield* routeConnectProvider(approval.value);
});

const anonymousReview = Effect.fn(function* (request: Request, browserOrigin: string) {
  if (request.headers.get("origin") !== browserOrigin) {
    return oauthResponse({ body: { error: "forbidden_origin" }, status: 403 });
  }

  const query = new URL(request.url).searchParams;

  if (new Set(query.keys()).size !== Array.from(query.keys()).length) {
    return invalidRequest();
  }

  const reference = Schema.decodeUnknownOption(Schema.Struct({ requestId: Schema.String }), {
    onExcessProperty: "error",
  })(Object.fromEntries(query));

  if (Option.isNone(reference)) return invalidRequest();
  const sql = yield* SqliteClient;
  const current = yield* Clock.currentTimeMillis;

  const [row] =
    yield* sql`SELECT r.request_json,c.metadata_json,r.expires_at_ms FROM oauth_review_requests r JOIN oauth_public_clients c ON c.id=r.client_id WHERE r.id=${reference.value.requestId} AND r.expires_at_ms>${current} AND r.completed=0 AND r.user_id IS NULL`;

  if (row === undefined) return invalidRequest();
  const frozen = yield* Schema.decodeUnknownEffect(FrozenReview)(row);
  const scopes = requestedScopes(Option.fromUndefinedOr(frozen.request_json.scope));

  if (Option.isNone(scopes)) return invalidRequest();

  return yield* projectReview({
    row: {
      request_json: yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(
        frozen.request_json
      ),
      metadata_json: yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(
        frozen.metadata_json
      ),
      expires_at_ms: DateTime.makeUnsafe(frozen.expires_at_ms),
    },
    requestId: reference.value.requestId,
    scopes: scopes.value,
    current,
    visitor: "unknown",
  });
});

const routeWebOAuth = Effect.fn(function* (
  request: Request,
  path: string,
  input: Readonly<{
    routeBrowser: () => Effect.Effect<Response>;
    routeConnectProvider: ConnectProviderRoute;
  }>
) {
  if (path === oauthPaths.connect && request.method === "POST") {
    const providerApproval = yield* connectProviderApprovalRequest(
      request,
      input.routeConnectProvider
    );

    if (providerApproval !== undefined) return providerApproval;
  }

  return yield* input.routeBrowser();
});

export const nativePublicOAuth = Effect.fn(
  function* (input: {
    request: Request;
    browserOrigin: string;
    environment: UserStoreBindings;
    routeBrowser: () => Effect.Effect<Response>;
    routeConnectProvider: ConnectProviderRoute;
  }) {
    const { request } = input,
      path = new URL(request.url).pathname;

    if (new TextEncoder().encode(request.url).length > maximumBootstrapBytes) {
      return invalidRequest();
    }

    const source = Schema.decodeUnknownOption(OAuthSource)(request.headers.get("x-oauth-source"));

    if (Option.isNone(source)) {
      return oauthResponse({ body: { error: "temporarily_unavailable" }, status: 503 });
    }

    const sql = yield* SqliteClient;

    return yield* Effect.acquireUseRelease(
      begin(source.value, flowForPath(path), path === oauthPaths.register),
      (lease) =>
        Effect.gen(function* () {
          if (Option.isNone(lease)) {
            return oauthResponse({ body: { error: "slow_down" }, status: 429 });
          }

          if (path === oauthPaths.register) {
            return yield* registerPublic(request);
          }

          if (path === oauthPaths.authorize) {
            return yield* authorize(request, source.value, input.browserOrigin);
          }

          if (path === oauthPaths.mcp) {
            return yield* forwardAccess(request, input.environment.USER_STORE);
          }

          if (path === oauthPaths.token) {
            return yield* forwardToken(request, input.environment.USER_STORE);
          }

          if (anonymousReviewRequest(path, request)) {
            return yield* anonymousReview(request, input.browserOrigin);
          }

          if (path.startsWith("/web/oauth/")) {
            return yield* routeWebOAuth(request, path, input);
          }

          return discoveryResponse(path);
        }),
      (lease) =>
        Effect.forEach(
          Option.toArray(lease),
          (id) => sql`DELETE FROM oauth_leases WHERE id=${id}`
        ).pipe(Effect.tapError(Effect.logDebug), Effect.ignore)
    );
  },
  Effect.tapCause(Effect.logDebug),
  Effect.catchCause(() =>
    Effect.succeed(oauthResponse({ body: { error: "temporarily_unavailable" }, status: 503 }))
  )
);
