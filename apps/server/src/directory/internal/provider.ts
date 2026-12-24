import { proofPolicy } from "~/browser-login/browser-login-contract";
import { chargeBootstrapWindows } from "./admission";
import { Clock, Effect, Option, type PlatformError, Redacted, Result, Schema } from "effect";
import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import {
  AppProviderTicket,
  AuthenticationProvider,
  CompleteAppProviderAuthentication,
  CompleteAppleAuthentication,
  ProviderBrowserProof,
  SheetProvider,
  StartAppProviderAuthentication,
  StartProviderAuthentication,
  appProviderPaths,
  appProviderTicketParameter,
  appleAppAudience,
  appleAppProviderPaths,
  appleProviderPaths,
  microsoftProviderPaths,
  providerPaths,
} from "~/provider-authentication/declarations";
import { webSignupDisclosure } from "~/consent/operations";
import { boundedJsonBody, readBoundedRequestBody } from "~/http/http";
import { RequestBodyPolicy } from "~/http/http-contract";
import { WebSessionCarrier } from "~/canonical-policy/declarations";
import { digestBytes, newId, newSecret } from "~/secret-material/secret-material";
import { withStoreCapacity } from "~/runtime/sqlite/sqlite";
import {
  type Validation,
  appReturnRedirect,
  appTicketResponse,
  authorizationUrl,
  callbackRedirect,
  cookieVerifier,
  formPostRedirect,
  prepareAttempt,
  providerConfiguration,
  providerRejectionReason,
  redirectTo,
  startedResponse,
  validCode,
  validateAppleToken,
  validateGoogleToken,
  validateMicrosoftToken,
  verifierCookie,
  verifyAppleIdentityToken,
} from "~/provider-authentication/provider-authentication";
import type { ProviderConfiguration } from "~/provider-authentication/provider-authentication-contract";
import {
  DirectoryWriteUnavailable,
  FrozenBrowserHandoff,
  bootstrapCompleteUrl,
} from "~/directory/directory-contract";
import { digestVerifier, invalidProvider, unavailable } from "~/browser-login/browser-login";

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

const identityTokenPolicy = Schema.decodeSync(RequestBodyPolicy)({
  maximumBytes: 12288,
  deadlineMilliseconds: 2000,
});

const webProviderPaths = {
  google: providerPaths,
  microsoft: microsoftProviderPaths,
  apple: appleProviderPaths,
} as const;

const nativeApple = ({
  provider,
  carrier,
}: Readonly<{ provider: AuthenticationProvider; carrier: WebSessionCarrier }>): boolean =>
  provider === "apple" && carrier === "app";

const startable = ({
  environment,
  provider,
  native,
}: Readonly<{
  environment: Environment;
  provider: AuthenticationProvider;
  native: boolean;
}>): boolean => native || providerConfiguration({ environment, provider }).configured;

const StartInput = {
  browser: StartProviderAuthentication,
  app: StartAppProviderAuthentication,
} as const;

const startAttempt = Effect.fn(function* (
  request: Request,
  environment: Environment,
  { provider, carrier }: Readonly<{ provider: AuthenticationProvider; carrier: WebSessionCarrier }>
) {
  const native = nativeApple({ provider, carrier });

  if (!startable({ environment, provider, native })) return unavailable();

  const input = yield* boundedJsonBody({
    request,
    policy: proofPolicy,
    schema: StartInput[carrier],
  });

  if (Option.isNone(input)) return invalidProvider();
  const { pairingId, privateVerifier, intent } = input.value;
  const disclosure = webSignupDisclosure();

  if (input.value.intent === "signup" && input.value.consentRevision !== disclosure.revision) {
    return invalidProvider();
  }

  const prepared = yield* prepareAttempt(disclosure);

  const ticket = Redacted.value(yield* newSecret);

  const ticketDigest =
    carrier === "app" && !native ? yield* digestBytes(new TextEncoder().encode(ticket)) : null;

  const cookieDigest =
    carrier === "app" ? new Uint8Array(prepared.challenge.length) : prepared.challenge;

  const sql = yield* SqliteClient;

  return yield* Effect.gen(function* () {
    const proof = yield* proveUnbound(pairingId, privateVerifier);

    if (Option.isNone(proof)) return invalidProvider();

    yield* sql`INSERT INTO provider_attempts(id,pairing_id,provider,cookie_digest,nonce,intent,disclosure,accepted_at_ms,expires_at_ms,state,carrier,ticket_digest) VALUES(${prepared.state},${pairingId},${provider},${cookieDigest},${prepared.nonce},${intent},${intent === "signup" ? prepared.snapshot : null},${intent === "signup" ? prepared.current : null},${proof.value},'pending',${carrier},${ticketDigest}) ON CONFLICT(pairing_id) DO UPDATE SET id=excluded.id,provider=excluded.provider,cookie_digest=excluded.cookie_digest,nonce=excluded.nonce,intent=excluded.intent,disclosure=excluded.disclosure,accepted_at_ms=excluded.accepted_at_ms,expires_at_ms=excluded.expires_at_ms,state='pending',issuer=NULL,subject=NULL,contact_email=NULL,carrier=excluded.carrier,ticket_digest=excluded.ticket_digest`;

    if (native) return json({ nonce: prepared.nonce });

    return carrier === "app"
      ? appTicketResponse(ticket)
      : startedResponse({ environment, provider, ...prepared });
  }).pipe(withStoreCapacity("growth"));
});

const appReturn = (environment: Environment, provider: SheetProvider): Response =>
  callbackRedirect({ environment, provider, carrier: "app", clearCookie: false });

const authorize = Effect.fn(function* (
  request: Request,
  environment: Environment,
  provider: SheetProvider
) {
  const tickets = new URL(request.url).searchParams.getAll(appProviderTicketParameter);
  const [ticket = ""] = tickets;

  if (
    !providerConfiguration({ environment, provider }).configured ||
    tickets.length !== 1 ||
    Option.isNone(Schema.decodeOption(AppProviderTicket)(ticket))
  ) {
    return appReturn(environment, provider);
  }

  const ticketDigest = yield* digestBytes(new TextEncoder().encode(ticket));
  const verifier = Redacted.value(yield* newSecret);
  const challenge = yield* digestBytes(new TextEncoder().encode(verifier));
  const sql = yield* SqliteClient;
  const current = yield* Clock.currentTimeMillis;

  const [row] =
    yield* sql`UPDATE provider_attempts SET cookie_digest=${challenge},ticket_digest=NULL WHERE ticket_digest=${ticketDigest} AND carrier='app' AND provider=${provider} AND state='pending' AND expires_at_ms>${current} RETURNING id,nonce`;

  if (row === undefined) return appReturn(environment, provider);

  const attempt = yield* Schema.decodeUnknownEffect(
    Schema.Struct({ id: Schema.String, nonce: Schema.String })
  )(row);

  return redirectTo({
    location: authorizationUrl({
      environment,
      provider,
      state: attempt.id,
      nonce: attempt.nonce,
      challenge,
    }),
    cookie: verifierCookie({ environment, provider, verifier }),
  });
});

const AttemptCarrier = Schema.Struct({ carrier: WebSessionCarrier });

const attemptCarrier = Effect.fn(function* (id: string) {
  const sql = yield* SqliteClient;
  const [row] = yield* sql`SELECT carrier FROM provider_attempts WHERE id=${id}`;

  return row === undefined
    ? "browser"
    : (yield* Schema.decodeUnknownEffect(AttemptCarrier)(row)).carrier;
});

const callbackState = (query: URLSearchParams): string => query.get("state") ?? "";

const validCallbackState = (query: URLSearchParams, state: string, configured: boolean): boolean =>
  configured && /^[A-Za-z0-9_-]{43}$/u.test(state) && query.getAll("state").length === 1;

type VerifiedIdentity = Readonly<{
  issuer: string;
  subject: string;
  contactEmail: Option.Option<string>;
  expiresAtMs: number;
}>;

const settleVerified = Effect.fn(function* (
  id: string,
  identity: VerifiedIdentity,
  returnDigest: Option.Option<Uint8Array>
) {
  const sql = yield* SqliteClient;
  const settled = yield* Clock.currentTimeMillis;

  const verified =
    yield* sql`UPDATE provider_attempts SET state='verified',issuer=${identity.issuer},subject=${identity.subject},contact_email=${Option.getOrNull(identity.contactEmail)},expires_at_ms=MIN(expires_at_ms,${identity.expiresAtMs}),return_digest=${Option.getOrNull(returnDigest)} WHERE id=${id} AND state='exchanging' AND expires_at_ms>${settled} RETURNING 1`;

  return verified.length === 1;
});

const settleCallback = Effect.fn(function* (
  id: string,
  carrier: WebSessionCarrier,
  identity: VerifiedIdentity
) {
  if (carrier !== "app") {
    yield* settleVerified(id, identity, Option.none());

    return Option.none<string>();
  }

  const returnProof = Redacted.value(yield* newSecret);
  const returnDigest = yield* digestBytes(new TextEncoder().encode(returnProof));
  const verified = yield* settleVerified(id, identity, Option.some(returnDigest));

  return verified ? Option.some(returnProof) : Option.none<string>();
});

const rejectAttempt = Effect.fn(function* (
  id: string,
  provider: AuthenticationProvider,
  failure: unknown
) {
  const sql = yield* SqliteClient;

  yield* Effect.log({
    component: "api",
    operation: "provider.authentication",
    provider,
    reason: providerRejectionReason(failure),
  });
  yield* sql`UPDATE provider_attempts SET state='rejected' WHERE id=${id} AND state='exchanging'`;
});

const callbackIdentity = Effect.fn(function* (
  provider: AuthenticationProvider,
  evidence: Validation
) {
  if (provider === "google") return yield* validateGoogleToken(evidence);

  if (provider === "microsoft") return yield* validateMicrosoftToken(evidence);

  return yield* validateAppleToken(evidence);
});

const callback = Effect.fn(function* (
  request: Request,
  environment: Environment,
  { provider, query }: Readonly<{ provider: AuthenticationProvider; query: URLSearchParams }>
) {
  const config = providerConfiguration({ environment, provider });
  const id = callbackState(query);
  const verifier = cookieVerifier({ request, cookieName: config.cookieName });

  if (!validCallbackState(query, id, config.configured)) {
    return callbackRedirect({ environment, provider, carrier: "browser", clearCookie: false });
  }

  const carrier = yield* attemptCarrier(id);

  if (Option.isNone(verifier)) {
    return callbackRedirect({ environment, provider, carrier, clearCookie: false });
  }

  const digest = yield* digestBytes(new TextEncoder().encode(verifier.value));
  const sql = yield* SqliteClient;
  const current = yield* Clock.currentTimeMillis;

  const [row] =
    yield* sql`UPDATE provider_attempts SET state='exchanging' WHERE id=${id} AND cookie_digest=${digest} AND provider=${provider} AND expires_at_ms>${current} AND state='pending' RETURNING id,nonce,expires_at_ms`;

  if (row === undefined) {
    return callbackRedirect({ environment, provider, carrier, clearCookie: false });
  }

  const attempt = yield* Schema.decodeUnknownEffect(
    Schema.Struct({ id: Schema.String, nonce: Schema.String, expires_at_ms: Schema.Int })
  )(row);

  const evidence = { environment, provider, query, attempt, verifier: verifier.value };

  const result = yield* Effect.result(
    Effect.gen(function* () {
      if (!validCode(query)) return yield* Effect.fail("invalid");

      return yield* Effect.timeout(callbackIdentity(provider, evidence), "10 seconds");
    })
  );

  if (Result.isSuccess(result)) {
    const returnProof = yield* settleCallback(id, carrier, result.success);

    if (Option.isSome(returnProof)) {
      return appReturnRedirect({ environment, provider, returnProof: returnProof.value });
    }
  } else {
    yield* rejectAttempt(id, provider, result.failure);
  }

  return callbackRedirect({ environment, provider, carrier, clearCookie: true });
});

export const inspectHandoff = Effect.fn(function* (id: string) {
  const sql = yield* SqliteClient;

  const [raw] =
    yield* sql`SELECT p.user_id,attempt.id,p.id AS pairing_id,p.ordinal,p.verifier_digest,p.expires_at_ms AS pairing_expires_at_ms,attempt.expires_at_ms,p.wrong_attempts,p.last_poll_ms,p.minimum_poll_seconds,attempt.issuer,attempt.subject,attempt.contact_email,r.creation_attempt,r.established,attempt.disclosure,attempt.accepted_at_ms,attempt.intent,attempt.carrier FROM provider_attempts attempt JOIN browser_pairings p ON p.id=attempt.pairing_id JOIN provider_routes r ON r.issuer=attempt.issuer AND r.subject=attempt.subject AND r.user_id=p.user_id WHERE attempt.id=${id} AND attempt.state='bound'`;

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
  returned: Schema.NullOr(Schema.Literals([0, 1])),
});

const completableSubject = (attempt: typeof Attempt.Type): boolean =>
  attempt.returned === 1 &&
  attempt.state === "verified" &&
  attempt.intent !== "link" &&
  attempt.issuer !== null &&
  attempt.subject !== null;

const reserveProvider = Effect.fn(function* (
  attempt: typeof Attempt.Type,
  proof: typeof ProviderBrowserProof.Type
) {
  const sql = yield* SqliteClient;
  const { pairingId } = proof;

  if (!completableSubject(attempt)) return invalidProvider();

  if (attempt.intent === "signup") {
    yield* sql`INSERT INTO provider_routes(issuer,subject,user_id,creation_attempt) VALUES(${attempt.issuer},${attempt.subject},${newId()},${attempt.id}) ON CONFLICT DO NOTHING`;
  }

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
    yield* sql`UPDATE provider_attempts SET state='bound',cookie_digest=zeroblob(32),nonce='',return_digest=NULL WHERE id=${attempt.id} AND state='verified' RETURNING 1`
  );

  return { user, id: attempt.id };
});

type Handoff = Readonly<{
  provider: AuthenticationProvider;
  carrier: WebSessionCarrier;
  complete: boolean;
}>;

type HandoffProof = typeof ProviderBrowserProof.Type &
  Readonly<{ returnDigest: Option.Option<Uint8Array> }>;

const prepareHandoff = Effect.fn(function* (
  proof: HandoffProof,
  { provider, carrier, complete }: Handoff
) {
  const sql = yield* SqliteClient;
  const { pairingId } = proof;

  const [raw] =
    yield* sql`SELECT attempt.id,attempt.intent,attempt.state,attempt.issuer,attempt.subject,p.user_id,(attempt.carrier='browser' OR attempt.return_digest=${Option.getOrNull(proof.returnDigest)}) AS returned FROM provider_attempts attempt JOIN browser_pairings p ON p.id=attempt.pairing_id WHERE attempt.pairing_id=${pairingId} AND attempt.provider=${provider} AND attempt.carrier=${carrier} AND NOT EXISTS(SELECT 1 FROM erasure_barriers WHERE user_id=p.user_id) AND attempt.expires_at_ms>${yield* Clock.currentTimeMillis}`;

  if (raw === undefined) return invalidProvider();
  const attempt = yield* Schema.decodeUnknownEffect(Attempt)(raw);

  if (attempt.user_id !== null) return { user: attempt.user_id, id: attempt.id };

  if (Option.isNone(yield* proveUnbound(proof.pairingId, proof.privateVerifier))) {
    return invalidProvider();
  }

  if (complete) return yield* reserveProvider(attempt, proof);

  return json({
    status: ["verified", "rejected"].includes(attempt.state) ? attempt.state : "pending",
  });
});

const handoffProof = Effect.fn(function* (
  request: Request,
  { carrier, complete }: Handoff
): Effect.fn.Return<Option.Option<HandoffProof>, PlatformError.PlatformError> {
  if (carrier !== "app" || !complete) {
    const proof = yield* boundedJsonBody({
      request,
      policy: proofPolicy,
      schema: ProviderBrowserProof,
    });

    return Option.map(proof, (value) => ({ ...value, returnDigest: Option.none() }));
  }

  const proof = yield* boundedJsonBody({
    request,
    policy: proofPolicy,
    schema: CompleteAppProviderAuthentication,
  });

  if (Option.isNone(proof)) return Option.none();
  const { returnProof, ...value } = proof.value;

  return Option.some({
    ...value,
    returnDigest: Option.some(yield* digestBytes(new TextEncoder().encode(returnProof))),
  });
});

const routeProvider = Effect.fn(function* (
  request: Request,
  environment: Environment,
  handoff: Handoff
) {
  const proof = yield* handoffProof(request, handoff);

  if (Option.isNone(proof)) return invalidProvider();

  return yield* handOff(proof.value, environment, handoff);
});

const handOff = Effect.fn(function* (
  proof: HandoffProof,
  environment: Environment,
  handoff: Handoff
) {
  const { complete } = handoff;
  const { pairingId, privateVerifier } = proof;

  if (!complete) {
    const refusal = yield* chargeBootstrapWindows([
      { scope: "poll:" + (yield* digestVerifier(privateVerifier)), limit: 5, duration: 5000 },
    ]);

    if (Option.isSome(refusal)) return refusal.value;
  }

  const sql = yield* SqliteClient;

  const result = yield* prepareHandoff(proof, handoff).pipe(
    withStoreCapacity(complete ? "growth" : "required")
  );

  if (isResponse(result)) return result;

  const body = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
    pairingId,
    privateVerifier,
    id: result.id,
  });

  const response = yield* Effect.tryPromise((signal) =>
    environment.USER_STORE.getByName(result.user).fetch(
      complete ? bootstrapCompleteUrl : "https://user.invalid/bootstrap/status",
      { method: "POST", headers: { "content-type": "application/json" }, body, signal }
    )
  ).pipe(Effect.result);

  if (complete) {
    const fenced = yield* sql.withTransaction(
      Effect.gen(function* () {
        if ((yield* sql`SELECT 1 FROM erasure_barriers WHERE user_id=${result.user}`).length > 0) {
          return true;
        }

        if (Result.isFailure(response) || !response.success.ok) return false;
        yield* sql`UPDATE provider_attempts SET acknowledged=1 WHERE id=${result.id} AND state='bound'`;
        yield* sql`UPDATE provider_routes SET established=1 WHERE creation_attempt=${result.id} AND user_id=${result.user}`;

        return false;
      })
    );

    if (fenced) return invalidProvider();
  }

  return yield* Effect.fromResult(response);
});

const getProvider = Effect.fn(function* (
  request: Request,
  environment: Environment,
  provider: AuthenticationProvider
) {
  const url = new URL(request.url);

  if (url.pathname === providerPaths.disclosure) {
    const { text, revision, policy } = webSignupDisclosure();

    return json({ text, revision, policy: { publicUrl: policy.publicUrl } });
  }

  if (url.pathname === webProviderPaths[provider].callback) {
    return yield* callback(request, environment, { provider, query: url.searchParams });
  }

  return invalidProvider();
});

const formContentType = "application/x-www-form-urlencoded";

const appleFormCallback = Effect.fn(function* (request: Request, environment: Environment) {
  if (
    !providerConfiguration({ environment, provider: "apple" }).configured ||
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== formContentType
  ) {
    return invalidProvider();
  }

  const body = yield* readBoundedRequestBody(request, identityTokenPolicy).pipe(
    Effect.tapError((error) =>
      Effect.logDebug({
        component: "http",
        operation: "appleFormCallback",
        outcome: "rejected",
        reason: error._tag,
      })
    ),
    Effect.option
  );

  if (Option.isNone(body)) return invalidProvider();

  return formPostRedirect({
    environment,
    provider: "apple",
    form: new URLSearchParams(new TextDecoder().decode(body.value)),
  });
});

const claimNativeApple = Effect.fn(function* (proof: typeof ProviderBrowserProof.Type) {
  if (Option.isNone(yield* proveUnbound(proof.pairingId, proof.privateVerifier))) {
    return Option.none<Readonly<{ id: string; nonce: string }>>();
  }

  const sql = yield* SqliteClient;
  const current = yield* Clock.currentTimeMillis;

  const [row] =
    yield* sql`UPDATE provider_attempts SET state='exchanging' WHERE pairing_id=${proof.pairingId} AND provider='apple' AND carrier='app' AND state='pending' AND expires_at_ms>${current} RETURNING id,nonce`;

  return row === undefined
    ? Option.none()
    : Option.some(
        yield* Schema.decodeUnknownEffect(
          Schema.Struct({ id: Schema.String, nonce: Schema.String })
        )(row)
      );
});

const completeNativeApple = Effect.fn(function* (request: Request, environment: Environment) {
  const input = yield* boundedJsonBody({
    request,
    policy: identityTokenPolicy,
    schema: CompleteAppleAuthentication,
  });

  if (Option.isNone(input)) return invalidProvider();
  const { identityToken, ...proof } = input.value;
  const returnDigest = yield* digestBytes(new TextEncoder().encode(Redacted.value(identityToken)));
  const claimed = yield* claimNativeApple(proof);

  if (Option.isSome(claimed)) {
    const { id, nonce } = claimed.value;

    const verified = yield* verifyAppleIdentityToken({
      token: identityToken,
      audience: appleAppAudience,
      nonce,
    }).pipe(Effect.timeout("10 seconds"), Effect.result);

    yield* Result.isSuccess(verified)
      ? settleVerified(id, verified.success, Option.some(returnDigest))
      : rejectAttempt(id, "apple", verified.failure);
  }

  return yield* handOff({ ...proof, returnDigest: Option.some(returnDigest) }, environment, {
    provider: "apple",
    carrier: "app",
    complete: true,
  });
});

const nativeAppleRequest = Effect.fn(function* (request: Request, environment: Environment) {
  if (request.method !== "POST") return invalidProvider();

  if (new URL(request.url).pathname === appleAppProviderPaths.start) {
    return yield* startAttempt(request, environment, { provider: "apple", carrier: "app" });
  }

  return yield* completeNativeApple(request, environment);
});

const appProvider = (path: string): Option.Option<SheetProvider> =>
  Option.fromUndefinedOr(
    SheetProvider.literals.find((provider) =>
      Object.values(appProviderPaths[provider]).some((owned) => owned === path)
    )
  );

const postProvider = Effect.fn(function* (
  request: Request,
  environment: Environment,
  {
    provider,
    carrier,
    paths,
  }: Readonly<{
    provider: AuthenticationProvider;
    carrier: WebSessionCarrier;
    paths: Readonly<{ start: string; complete: string }>;
  }>
) {
  if (request.method !== "POST") return invalidProvider();

  const path = new URL(request.url).pathname;

  if (path === paths.start) return yield* startAttempt(request, environment, { provider, carrier });

  return yield* routeProvider(request, environment, {
    provider,
    carrier,
    complete: path === paths.complete,
  });
});

const appProviderRequest = Effect.fn(function* (
  request: Request,
  environment: Environment,
  provider: SheetProvider
) {
  const path = new URL(request.url).pathname;
  const paths = appProviderPaths[provider];

  if (path === paths.authorize) {
    return request.method === "GET"
      ? yield* authorize(request, environment, provider)
      : invalidProvider();
  }

  return yield* postProvider(request, environment, { provider, carrier: "app", paths });
});

const webProvider = (path: string): Option.Option<AuthenticationProvider> =>
  Option.fromUndefinedOr(
    AuthenticationProvider.literals.find((provider) =>
      Object.values(webProviderPaths[provider]).some((owned) => owned === path)
    )
  );

export const providerRequest = Effect.fn(function* (request: Request, environment: Environment) {
  const path = new URL(request.url).pathname;
  const app = appProvider(path);

  if (Option.isSome(app)) return yield* appProviderRequest(request, environment, app.value);

  if (Object.values(appleAppProviderPaths).some((owned) => owned === path)) {
    return yield* nativeAppleRequest(request, environment);
  }

  if (path === appleProviderPaths.callback && request.method === "POST") {
    return yield* appleFormCallback(request, environment);
  }

  const web = webProvider(path);

  if (Option.isNone(web)) return invalidProvider();

  const provider = web.value;
  const paths = webProviderPaths[provider];

  if (request.method === "GET") {
    return yield* getProvider(request, environment, provider);
  }

  return yield* postProvider(request, environment, { provider, carrier: "browser", paths });
});
