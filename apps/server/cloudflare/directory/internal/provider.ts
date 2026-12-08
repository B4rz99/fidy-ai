import { proofPolicy } from "../../browser-login/contract";
import { chargeBootstrapWindows } from "./admission";
import { Clock, Effect, Option, Result, Schema } from "effect";
import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import {
  type AuthenticationProvider,
  ProviderBrowserProof,
  StartProviderAuthentication,
  microsoftProviderPaths,
  providerPaths,
} from "../../../src/shell/provider-authentication/contract";
import type { OAuthApproval } from "../../../src/shell/oauth-agents/contract";
import { BackupRecoveryCode } from "../../../src/core/recovery/contract";
import { webSignupDisclosure } from "../../../src/shell/consent/operations";
import { boundedJsonBody } from "../../http/operations";
import { digestBytes, newId } from "../../secret-material/operations";
import { withStoreCapacity } from "../../runtime/sqlite/operations";
import {
  callbackRedirect,
  cookieVerifier,
  prepareAttempt,
  providerConfiguration,
  providerRejectionReason,
  startedResponse,
  validCode,
  validateGoogleToken,
  validateMicrosoftToken,
} from "../../provider-authentication/operations";
import type { ProviderConfiguration } from "../../provider-authentication/contract";
import {
  DirectoryWriteUnavailable,
  FrozenBrowserHandoff,
  RoutedBootstrapProof,
  RoutedOAuthApproval,
  type UserStoreBindings,
  bootstrapCompleteUrl,
  oauthProviderApprovalUrl,
} from "../contract";
import { digestVerifier, invalidProvider, unavailable } from "../../browser-login/operations";
import { recoveryCodeDigest } from "../../recovery/operations";

type Environment = ProviderConfiguration &
  Readonly<{ USER_STORE: Pick<DurableObjectNamespace, "getByName"> }>;

const isResponse = Schema.is(Schema.instanceOf(Response));

const json = (body: unknown): Response =>
  Response.json(body, {
    headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" },
  });

export const proveUnbound = Effect.fn(function* (id: string, verifier: string) {
  const digest = yield* digestVerifier(verifier);
  const sql = yield* SqliteClient;
  const current = yield* Clock.currentTimeMillis;

  const [row] =
    yield* sql`SELECT expires_at_ms FROM browser_pairings WHERE id=${id} AND verifier_digest=${digest} AND user_id IS NULL AND expires_at_ms>${current} AND wrong_attempts<5`;

  if (row === undefined) {
    yield* sql`UPDATE browser_pairings SET wrong_attempts=wrong_attempts+1 WHERE id=${id} AND user_id IS NULL AND verifier_digest<>${digest} AND wrong_attempts<5 AND expires_at_ms>${current}`;

    return Option.none<number>();
  }

  return Option.some(yield* Schema.decodeUnknownEffect(Schema.Int)(row.expires_at_ms));
});

const reviewableRequest = Effect.fn(function* (requestId: Option.Option<string>, current: number) {
  if (Option.isNone(requestId)) return true;

  const sql = yield* SqliteClient;

  const reviewable =
    yield* sql`SELECT 1 FROM oauth_review_requests WHERE id=${requestId.value} AND expires_at_ms>${current} AND completed=0`;

  return reviewable.length === 1;
});

const start = Effect.fn(function* (
  request: Request,
  environment: Environment,
  provider: AuthenticationProvider
) {
  if (!providerConfiguration({ environment, provider }).configured) return unavailable();

  const input = yield* boundedJsonBody({
    request,
    policy: proofPolicy,
    schema: StartProviderAuthentication,
  });

  if (Option.isNone(input)) return invalidProvider();
  const { pairingId, privateVerifier, intent } = input.value;
  const disclosure = webSignupDisclosure();

  if (
    (input.value.intent === "signup" || input.value.intent === "oauth") &&
    input.value.consentRevision !== disclosure.revision
  ) {
    return invalidProvider();
  }

  const prepared = yield* prepareAttempt(disclosure);
  const sql = yield* SqliteClient;

  return yield* Effect.gen(function* () {
    const proof = yield* proveUnbound(pairingId, privateVerifier);

    if (Option.isNone(proof)) return invalidProvider();

    const reviewRequest = Option.fromUndefinedOr(
      input.value.intent === "oauth" ? input.value.requestId : undefined
    );

    if (!(yield* reviewableRequest(reviewRequest, prepared.current))) return invalidProvider();

    yield* sql`INSERT INTO provider_attempts(id,pairing_id,provider,cookie_digest,nonce,intent,disclosure,accepted_at_ms,expires_at_ms,state,review_request_id) VALUES(${prepared.state},${pairingId},${provider},${prepared.challenge},${prepared.nonce},${intent},${intent === "signup" || intent === "oauth" ? prepared.snapshot : null},${intent === "signup" || intent === "oauth" ? prepared.current : null},${proof.value},'pending',${Option.getOrNull(reviewRequest)}) ON CONFLICT(pairing_id) DO UPDATE SET id=excluded.id,provider=excluded.provider,cookie_digest=excluded.cookie_digest,nonce=excluded.nonce,intent=excluded.intent,disclosure=excluded.disclosure,accepted_at_ms=excluded.accepted_at_ms,expires_at_ms=excluded.expires_at_ms,state='pending',issuer=NULL,subject=NULL,contact_email=NULL,review_request_id=excluded.review_request_id`;

    return startedResponse({ environment, provider, ...prepared });
  }).pipe(withStoreCapacity("growth"));
});

const callbackState = (query: URLSearchParams): string => query.get("state") ?? "";

const validCallbackState = (query: URLSearchParams, state: string, configured: boolean): boolean =>
  configured && /^[A-Za-z0-9_-]{43}$/u.test(state) && query.getAll("state").length === 1;

const callback = Effect.fn(function* (
  request: Request,
  environment: Environment,
  provider: AuthenticationProvider
) {
  const config = providerConfiguration({ environment, provider });
  const query = new URL(request.url).searchParams;
  const id = callbackState(query);
  const verifier = cookieVerifier({ request, cookieName: config.cookieName });

  if (!validCallbackState(query, id, config.configured) || Option.isNone(verifier)) {
    return callbackRedirect({ environment, provider, clearCookie: false });
  }

  const digest = yield* digestBytes(new TextEncoder().encode(verifier.value));
  const sql = yield* SqliteClient;
  const current = yield* Clock.currentTimeMillis;

  const [row] =
    yield* sql`UPDATE provider_attempts SET state='exchanging' WHERE id=${id} AND cookie_digest=${digest} AND provider=${provider} AND expires_at_ms>${current} AND state='pending' RETURNING id,nonce,expires_at_ms`;

  if (row === undefined) return callbackRedirect({ environment, provider, clearCookie: false });

  const attempt = yield* Schema.decodeUnknownEffect(
    Schema.Struct({ id: Schema.String, nonce: Schema.String, expires_at_ms: Schema.Int })
  )(row);

  const evidence = { environment, provider, query, attempt, verifier: verifier.value };

  const result = yield* Effect.result(
    Effect.gen(function* () {
      if (!validCode(query)) return yield* Effect.fail("invalid");

      if (provider === "google") {
        return yield* Effect.timeout(validateGoogleToken(evidence), "10 seconds");
      }

      return yield* Effect.timeout(validateMicrosoftToken(evidence), "10 seconds");
    })
  );

  if (Result.isSuccess(result)) {
    const settled = yield* Clock.currentTimeMillis;
    yield* sql`UPDATE provider_attempts SET state='verified',issuer=${result.success.issuer},subject=${result.success.subject},contact_email=${Option.getOrNull(result.success.contactEmail)},expires_at_ms=MIN(expires_at_ms,${result.success.expiresAtMs}) WHERE id=${id} AND state='exchanging' AND expires_at_ms>${settled}`;
  } else {
    yield* Effect.log({
      component: "api",
      operation: "provider.authentication",
      provider,
      reason: providerRejectionReason(result.failure),
    });
    yield* sql`UPDATE provider_attempts SET state='rejected' WHERE id=${id} AND state='exchanging'`;
  }

  return callbackRedirect({ environment, provider, clearCookie: true });
});

export const inspectHandoff = Effect.fn(function* (id: string) {
  const sql = yield* SqliteClient;

  const [raw] =
    yield* sql`SELECT p.user_id,attempt.id,p.id AS pairing_id,p.ordinal,p.verifier_digest,p.expires_at_ms AS pairing_expires_at_ms,attempt.expires_at_ms,p.wrong_attempts,p.last_poll_ms,p.minimum_poll_seconds,attempt.issuer,attempt.subject,attempt.contact_email,r.creation_attempt,r.established,attempt.disclosure,attempt.accepted_at_ms,attempt.intent,attempt.review_request_id FROM provider_attempts attempt JOIN browser_pairings p ON p.id=attempt.pairing_id JOIN provider_routes r ON r.issuer=attempt.issuer AND r.subject=attempt.subject AND r.user_id=p.user_id WHERE attempt.id=${id} AND attempt.state='bound'`;

  return yield* Schema.decodeUnknownEffect(Schema.NullOr(FrozenBrowserHandoff))(raw ?? null);
});

const requireWrite = (
  rows: ReadonlyArray<unknown>
): Effect.Effect<void, DirectoryWriteUnavailable> =>
  rows.length === 1 ? Effect.void : Effect.fail(new DirectoryWriteUnavailable());

const Attempt = Schema.Struct({
  id: Schema.String,
  intent: Schema.String,
  state: Schema.String,
  issuer: Schema.NullOr(Schema.String),
  subject: Schema.NullOr(Schema.String),
  user_id: Schema.NullOr(Schema.String),
});

const completableSubject = (attempt: typeof Attempt.Type): boolean =>
  attempt.state === "verified" &&
  attempt.intent !== "link" &&
  attempt.issuer !== null &&
  attempt.subject !== null;

const reserveCreationRoute = Effect.fn(function* (attempt: typeof Attempt.Type) {
  if (attempt.intent !== "signup" && attempt.intent !== "oauth") return;

  const sql = yield* SqliteClient;

  yield* sql`INSERT INTO provider_routes(issuer,subject,user_id,creation_attempt) VALUES(${attempt.issuer},${attempt.subject},${newId()},${attempt.id}) ON CONFLICT DO NOTHING`;
});

const reserveProvider = Effect.fn(function* (
  attempt: typeof Attempt.Type,
  proof: typeof ProviderBrowserProof.Type
) {
  const sql = yield* SqliteClient;
  const { pairingId } = proof;

  if (!completableSubject(attempt)) return invalidProvider();

  yield* reserveCreationRoute(attempt);

  const [route] =
    yield* sql`SELECT r.user_id,r.creation_attempt,r.established FROM provider_routes r
      WHERE r.issuer=${attempt.issuer} AND r.subject=${attempt.subject}
      AND NOT EXISTS(SELECT 1 FROM erasure_barriers b WHERE b.user_id=r.user_id)`;

  if (route === undefined) return invalidProvider();

  if (route.creation_attempt !== attempt.id && route.established !== 1) return unavailable();
  const user = yield* Schema.decodeUnknownEffect(Schema.String)(route.user_id);

  yield* requireWrite(
    yield* sql`UPDATE browser_pairings SET user_id=${user} WHERE id=${pairingId} AND user_id IS NULL RETURNING 1`
  );
  yield* requireWrite(
    yield* sql`UPDATE provider_attempts SET state='bound',cookie_digest=zeroblob(32),nonce='' WHERE id=${attempt.id} AND state='verified' RETURNING 1`
  );

  return { user, id: attempt.id, intent: attempt.intent };
});

const prepareHandoff = Effect.fn(function* (
  proof: typeof ProviderBrowserProof.Type,
  provider: AuthenticationProvider,
  complete: boolean
) {
  const sql = yield* SqliteClient;
  const { pairingId } = proof;

  const [raw] =
    yield* sql`SELECT attempt.id,attempt.intent,attempt.state,attempt.issuer,attempt.subject,p.user_id FROM provider_attempts attempt JOIN browser_pairings p ON p.id=attempt.pairing_id WHERE attempt.pairing_id=${pairingId} AND attempt.provider=${provider} AND NOT EXISTS(SELECT 1 FROM erasure_barriers WHERE user_id=p.user_id) AND attempt.expires_at_ms>${yield* Clock.currentTimeMillis}`;

  if (raw === undefined) return invalidProvider();
  const attempt = yield* Schema.decodeUnknownEffect(Attempt)(raw);

  if (attempt.user_id !== null) {
    return { user: attempt.user_id, id: attempt.id, intent: attempt.intent };
  }

  if (Option.isNone(yield* proveUnbound(proof.pairingId, proof.privateVerifier))) {
    return invalidProvider();
  }

  if (complete) return yield* reserveProvider(attempt, proof);

  return json({
    status: ["verified", "rejected"].includes(attempt.state) ? attempt.state : "pending",
  });
});

const refuseProviderPoll = Effect.fn(function* (complete: boolean, privateVerifier: string) {
  if (complete) return Option.none<Response>();

  return yield* chargeBootstrapWindows([
    { scope: "poll:" + (yield* digestVerifier(privateVerifier)), limit: 5, duration: 5000 },
  ]);
});

type RoutedAttempt = Exclude<Effect.Success<ReturnType<typeof prepareHandoff>>, Response>;

const CompletionBody = Schema.Union([
  Schema.Struct({
    status: Schema.Literals(["created", "disclosed"]),
    backupRecoveryCode: BackupRecoveryCode,
  }),
  Schema.Struct({ status: Schema.Literal("approved") }),
]);

const disclosedRecoveryDigest = Effect.fn(function* (
  intent: string,
  response: Result.Result<Response, unknown>
) {
  if (intent === "oauth" || Result.isFailure(response) || !response.success.ok) {
    return Option.none<Uint8Array>();
  }

  const completion = yield* Schema.decodeUnknownEffect(CompletionBody)(
    yield* Effect.tryPromise(() => response.success.clone().json())
  );

  if (!("backupRecoveryCode" in completion)) return Option.none<Uint8Array>();

  return Option.some(
    yield* Effect.tryPromise(() => recoveryCodeDigest(completion.backupRecoveryCode))
  );
});

const acknowledgeCompletion = Effect.fn(function* ({
  complete,
  result,
  response,
}: Readonly<{
  complete: boolean;
  result: RoutedAttempt;
  response: Result.Result<Response, unknown>;
}>) {
  const sql = yield* SqliteClient;

  if (!complete) return false;
  const recoveryDigest = yield* disclosedRecoveryDigest(result.intent, response);

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      if ((yield* sql`SELECT 1 FROM erasure_barriers WHERE user_id=${result.user}`).length > 0) {
        return true;
      }

      if (Result.isFailure(response) || !response.success.ok) return false;

      if (Option.isSome(recoveryDigest)) {
        yield* requireWrite(
          yield* sql`INSERT INTO recovery_routes(code_digest,user_id,attempt_id,revision,generation) VALUES(${recoveryDigest.value},${result.user},${result.id},1,1) RETURNING 1`
        );
      }

      yield* sql`UPDATE provider_attempts SET acknowledged=1 WHERE id=${result.id} AND state='bound'`;
      yield* sql`UPDATE provider_routes SET established=1 WHERE creation_attempt=${result.id} AND user_id=${result.user}`;

      return false;
    })
  );
});

const routeProvider = Effect.fn(function* (
  request: Request,
  environment: Environment,
  { provider, complete }: Readonly<{ provider: AuthenticationProvider; complete: boolean }>
) {
  const proof = yield* boundedJsonBody({
    request,
    policy: proofPolicy,
    schema: ProviderBrowserProof,
  });

  if (Option.isNone(proof)) return invalidProvider();
  const { privateVerifier } = proof.value;

  const refusal = yield* refuseProviderPoll(complete, privateVerifier);

  if (Option.isSome(refusal)) return refusal.value;

  const result = yield* prepareHandoff(proof.value, provider, complete).pipe(
    withStoreCapacity(complete ? "growth" : "required")
  );

  if (isResponse(result)) return result;

  if (complete && result.intent === "oauth") return invalidProvider();

  const body = yield* Schema.encodeEffect(Schema.fromJsonString(RoutedBootstrapProof))({
    ...proof.value,
    id: result.id,
  });

  const response = yield* Effect.tryPromise((signal) =>
    environment.USER_STORE.getByName(result.user).fetch(
      complete ? bootstrapCompleteUrl : "https://user.invalid/bootstrap/status",
      { method: "POST", headers: { "content-type": "application/json" }, body, signal }
    )
  ).pipe(Effect.result);

  if (yield* acknowledgeCompletion({ complete, result, response })) {
    return invalidProvider();
  }

  return yield* Effect.fromResult(response);
});

export const connectOAuthProviderApproval = Effect.fn(
  function* (
    approval: OAuthApproval,
    environment: Readonly<{ USER_STORE: UserStoreBindings["USER_STORE"] }>
  ) {
    const provider = approval.provider;

    if (provider === undefined) return invalidProvider();

    const result = yield* prepareHandoff(provider, provider.provider, true).pipe(
      withStoreCapacity("growth")
    );

    if (isResponse(result)) return result;

    if (result.intent !== "oauth") return invalidProvider();

    const body = yield* Schema.encodeEffect(Schema.fromJsonString(RoutedOAuthApproval))({
      choice: approval.choice,
      provider,
      handoff: result.id,
    });

    const response = yield* Effect.tryPromise((signal) =>
      environment.USER_STORE.getByName(result.user).fetch(oauthProviderApprovalUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        signal,
      })
    ).pipe(Effect.result);

    if (yield* acknowledgeCompletion({ complete: true, result, response })) {
      return invalidProvider();
    }

    return yield* Effect.fromResult(response);
  },
  Effect.tapCause(Effect.logDebug),
  Effect.catchCause(() => Effect.succeed(unavailable()))
);

const getProvider = Effect.fn(function* (
  request: Request,
  environment: Environment,
  provider: AuthenticationProvider
) {
  const path = new URL(request.url).pathname;
  const paths = provider === "google" ? providerPaths : microsoftProviderPaths;

  if (path === providerPaths.disclosure) {
    const { text, revision, policy } = webSignupDisclosure();

    return json({ text, revision, policy: { publicUrl: policy.publicUrl } });
  }

  if (path === paths.callback) {
    return yield* callback(request, environment, provider);
  }

  return invalidProvider();
});

export const providerRequest = Effect.fn(function* (request: Request, environment: Environment) {
  const path = new URL(request.url).pathname;
  const provider = path.includes("microsoft") ? "microsoft" : "google";
  const paths = provider === "google" ? providerPaths : microsoftProviderPaths;

  if (request.method === "GET") return yield* getProvider(request, environment, provider);

  if (request.method !== "POST") return invalidProvider();

  if (path === paths.start) return yield* start(request, environment, provider);

  return yield* routeProvider(request, environment, {
    provider,
    complete: path === paths.complete,
  });
});
