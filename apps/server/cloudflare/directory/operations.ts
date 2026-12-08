import { browserSessionBindingHeader } from "../../src/shell/browser-transport/contract";
import {
  DirectoryWriteUnavailable,
  EmailCapacityCommand,
  ExternalEventKey,
  type ExternalEventNamespace,
  ExternalEventRoute,
  type IngestionCapacity,
  PATRoute,
  SessionRoute,
  type UserStoreBindings,
  directoryName,
  emailCapacityUrl,
  externalLookupUrl,
  externalReserveUrl,
  mediaCapacityUrl,
  patRouteHeader,
  patRouteUrl,
  routeIssuedHeader,
  sessionRouteUrl,
  sourcePressureUrl,
} from "./contract";
import {
  absentSessionResponse,
  sessionBearer,
  sessionCookie,
  sessionCookieHeader,
  sessionDigest,
} from "../web-session/operations";
import type { WebSessionBearer } from "../../src/core/web-session/contract";
import type { WebSessionCarrier } from "../../src/shell/canonical-policy/contract";
import { appCarrierHeader } from "../web-session/contract";
import { patRouteProof } from "../tokens/operations";
import { chargeBootstrapWindows as chargeWindows } from "./internal/admission";
import {
  commitWhatsAppRoute as commitRoute,
  confirmWhatsAppRoute as confirmRoute,
  deferPinnedSignup as deferPinned,
  duePinnedSignups as duePinned,
  establishCommittedWhatsAppRoutes as establishCommittedRoutes,
  establishWhatsAppRoute as establishRoute,
  findWhatsAppRoute as findRoute,
  findWhatsAppRouteForAttempt as findRouteForAttempt,
  holdsWhatsAppRoute as holdsRoute,
  releaseCommittedWhatsAppRoute as releaseCommittedRoute,
  releaseWhatsAppRoute as releaseRoute,
  releaseStaleWhatsAppRoute as releaseStaleRoute,
  releaseUnestablishedWhatsAppRoute as releaseUnestablishedRoute,
  reserveWhatsAppRoute as reserveRoute,
} from "./internal/whatsapp-route";
import { Clock, Effect, Option, Schema } from "effect";
import {
  canonicalAdmissionUnavailable,
  noAuthority,
  rateLimited,
} from "../canonical-admission/operations";

export const chargeBootstrapWindows: typeof chargeWindows = (windows) => chargeWindows(windows);

export const findWhatsAppRoute: typeof findRoute = (caller) => findRoute(caller);

export const findWhatsAppRouteForAttempt: typeof findRouteForAttempt = (attempt) =>
  findRouteForAttempt(attempt);

export const holdsWhatsAppRoute: typeof holdsRoute = (user) => holdsRoute(user);

export const reserveWhatsAppRoute: typeof reserveRoute = (route) => reserveRoute(route);

export const commitWhatsAppRoute: typeof commitRoute = (attempt) => commitRoute(attempt);

export const confirmWhatsAppRoute: typeof confirmRoute = (attempt) => confirmRoute(attempt);

export const duePinnedSignups: typeof duePinned = (now, limit) => duePinned(now, limit);

export const deferPinnedSignup: typeof deferPinned = (route) => deferPinned(route);

export const establishWhatsAppRoute: typeof establishRoute = (attempt) => establishRoute(attempt);

export const establishCommittedWhatsAppRoutes: typeof establishCommittedRoutes = () =>
  establishCommittedRoutes();

export const releaseWhatsAppRoute: typeof releaseRoute = (attempt) => releaseRoute(attempt);

export const releaseCommittedWhatsAppRoute: typeof releaseCommittedRoute = (attempt) =>
  releaseCommittedRoute(attempt);

export const releaseUnestablishedWhatsAppRoute: typeof releaseUnestablishedRoute = (user) =>
  releaseUnestablishedRoute(user);

export const releaseStaleWhatsAppRoute: typeof releaseStaleRoute = (route) =>
  releaseStaleRoute(route);

const noContentStatus = 204;

const missingStatus = 404;

const missingRouteStatus = 404;

const unauthorizedStatus = 401;

const pressureStatus = 429;

type SessionRequest = { request: Request; environment: Partial<UserStoreBindings> };

type SessionCarrier = WebSessionCarrier | "browser-handoff";

const missingMountedSession = (carrier: SessionCarrier, expected: Option.Option<string>): boolean =>
  carrier === "browser" && Option.isNone(expected);

const issuedCarrier = (carrier: SessionCarrier): WebSessionCarrier =>
  carrier === "app" ? "app" : "browser";

const admitsRoute = (
  route: typeof SessionRoute.Type,
  expected: Option.Option<string>,
  carrier: SessionCarrier
): boolean =>
  route.carrier === issuedCarrier(carrier) &&
  !Option.exists(expected, (id) => id !== route.sessionId);

const carriedSession = (
  request: Request,
  carrier: SessionCarrier
): Option.Option<WebSessionBearer> =>
  carrier === "app" ? sessionBearer(request) : sessionCookie(request);

const userStoreHeaders = (
  request: Request,
  carrier: SessionCarrier,
  token: WebSessionBearer
): Headers => {
  const headers = new Headers(request.headers);
  headers.delete(appCarrierHeader);

  if (carrier === "app") {
    headers.delete("authorization");
    headers.set("cookie", sessionCookieHeader(token));
    headers.set(appCarrierHeader, "app");
  }

  return headers;
};

const routeCarriedSession = ({
  request,
  environment,
  carrier,
}: SessionRequest & { carrier: SessionCarrier }): Effect.Effect<Response> =>
  Effect.gen(function* () {
    const token = carriedSession(request, carrier);

    if (Option.isNone(token)) return noAuthority();
    const expected = Option.fromNullishOr(request.headers.get(browserSessionBindingHeader));

    if (missingMountedSession(carrier, expected)) return noAuthority();
    const digest = yield* Effect.tryPromise(() => sessionDigest(token.value));
    const { DIRECTORY, USER_STORE } = environment;

    if (DIRECTORY === undefined || USER_STORE === undefined) return canonicalAdmissionUnavailable();

    const response = yield* Effect.tryPromise((signal) =>
      DIRECTORY.getByName(directoryName).fetch(sessionRouteUrl, {
        method: "POST",
        body: new Uint8Array(digest).buffer,
        signal,
      })
    );

    if (response.status === missingRouteStatus) return noAuthority();

    if (!response.ok) return canonicalAdmissionUnavailable();

    const route = yield* Effect.tryPromise(() => response.json()).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(SessionRoute))
    );

    if (!admitsRoute(route, expected, carrier)) return noAuthority();
    const headers = userStoreHeaders(request, carrier, token.value);
    headers.set(browserSessionBindingHeader, route.sessionId);

    return yield* Effect.tryPromise((signal) =>
      USER_STORE.getByName(route.userId).fetch(new Request(request, { headers }), {
        signal: AbortSignal.any([request.signal, signal]),
      })
    );
  }).pipe(
    Effect.tapCause(() =>
      Effect.logWarning({
        component: "directory",
        operation: "routeSession",
        outcome: "unavailable",
      })
    ),
    Effect.catchCause(() => Effect.succeed(canonicalAdmissionUnavailable()))
  );

export const routeSessionRequest = (input: SessionRequest): Effect.Effect<Response> =>
  routeCarriedSession({ ...input, carrier: "browser" });

export const routeAppSessionRequest = (input: SessionRequest): Effect.Effect<Response> =>
  routeCarriedSession({ ...input, carrier: "app" });

export const routeConnectionCallback = (input: SessionRequest): Effect.Effect<Response> =>
  routeCarriedSession({ ...input, carrier: "browser-handoff" });

const includesMountedSession = (request: Request): boolean =>
  (request.headers.get("cookie") ?? "")
    .split(";")
    .some((cookie) => cookie.trim().startsWith("__Host-fidy_session="));

export const routePATRequest = Effect.fn(
  function* ({
    request,
    environment,
  }: Readonly<{ request: Request; environment: Partial<UserStoreBindings> }>) {
    const { DIRECTORY, USER_STORE } = environment;

    if (DIRECTORY === undefined || USER_STORE === undefined) return canonicalAdmissionUnavailable();

    if (includesMountedSession(request)) return noAuthority();
    const directory = DIRECTORY.getByName(directoryName);

    const refused = Effect.gen(function* () {
      const source = request.headers.get("x-canonical-source");

      if (source === null) return noAuthority();

      const pressure = yield* Effect.tryPromise((signal) =>
        directory.fetch(sourcePressureUrl, { method: "POST", body: source, signal })
      );

      if (pressure.status === pressureStatus) return rateLimited();

      return pressure.ok ? noAuthority() : canonicalAdmissionUnavailable();
    });

    const proof = patRouteProof(request);

    if (Option.isNone(proof)) return yield* refused;

    const lookup = yield* Effect.tryPromise((signal) =>
      directory.fetch(patRouteUrl, { method: "POST", body: proof.value.shortId, signal })
    );

    if (lookup.status === missingRouteStatus) return yield* refused;

    if (!lookup.ok) return canonicalAdmissionUnavailable();

    const route = yield* Schema.decodeUnknownEffect(PATRoute)(
      yield* Effect.tryPromise(() => lookup.json())
    );

    const headers = new Headers(request.headers);
    headers.set(patRouteHeader, route.patId);

    const response = yield* Effect.tryPromise((signal) =>
      USER_STORE.getByName(route.userId).fetch(new Request(request, { headers, signal }))
    );

    return response.status === unauthorizedStatus ? yield* refused : response;
  },
  Effect.tapCause(() =>
    Effect.logWarning({
      component: "directory",
      operation: "routePATRequest",
      outcome: "unavailable",
    })
  ),
  Effect.catchCause(() => Effect.succeed(canonicalAdmissionUnavailable()))
);

export const routeBootstrapRequest = ({
  request,
  environment,
}: Readonly<{
  request: Request;
  environment: Partial<UserStoreBindings>;
}>): Effect.Effect<Response> =>
  Effect.tryPromise((signal) => {
    if (environment.DIRECTORY === undefined) throw new Error("Directory unavailable");

    return environment.DIRECTORY.getByName(directoryName).fetch(new Request(request, { signal }));
  }).pipe(
    Effect.tapCause(() =>
      Effect.logWarning({
        component: "directory",
        operation: "routeBootstrapRequest",
        outcome: "unavailable",
      })
    ),
    Effect.catchCause(() => Effect.succeed(canonicalAdmissionUnavailable()))
  );

const browserContextRefusal = ({
  request,
  url,
  origin,
}: Readonly<{ request: Request; url: URL; origin: string }>): Option.Option<Response> => {
  if (url.searchParams.size > 0) {
    if (request.headers.get("origin") !== origin) {
      return Option.some(new Response(null, { status: 403 }));
    }

    if (
      url.searchParams.size !== 1 ||
      !["application", "transactions"].includes(url.searchParams.get("context") ?? "")
    ) {
      return Option.some(new Response(null, { status: 400 }));
    }
  }

  return Option.none();
};

const matchesMountedRoute = (request: Request, route: typeof SessionRoute.Type): boolean => {
  const expected = request.headers.get(browserSessionBindingHeader);

  if (route.carrier !== "browser") return false;

  return (
    expected === route.sessionId ||
    (expected === null && new URL(request.url).pathname === "/web/session/binding")
  );
};

export const routeBrowserSession = Effect.fn(
  function* (
    request: Request,
    environment: Partial<UserStoreBindings> & Readonly<{ BROWSER_ORIGIN: string }>
  ) {
    const url = new URL(request.url);
    const rejected = browserContextRefusal({ request, url, origin: environment.BROWSER_ORIGIN });

    if (Option.isSome(rejected)) return rejected.value;
    const cookie = sessionCookie(request);

    if (Option.isNone(cookie)) return absentSessionResponse(url.pathname);
    const { DIRECTORY, USER_STORE } = environment;

    if (DIRECTORY === undefined || USER_STORE === undefined) return canonicalAdmissionUnavailable();
    const digest = yield* Effect.tryPromise(() => sessionDigest(cookie.value));

    const response = yield* Effect.tryPromise((signal) =>
      DIRECTORY.getByName(directoryName).fetch(sessionRouteUrl, {
        method: "POST",
        body: new Uint8Array(digest).buffer,
        signal,
      })
    );

    if (response.status === missingStatus) return absentSessionResponse(url.pathname);

    if (!response.ok) return canonicalAdmissionUnavailable();

    const route = yield* Schema.decodeUnknownEffect(SessionRoute)(
      yield* Effect.tryPromise(() => response.json())
    );

    if (!matchesMountedRoute(request, route)) return noAuthority();
    const headers = new Headers(request.headers);
    headers.set(browserSessionBindingHeader, route.sessionId);

    return yield* Effect.tryPromise((signal) =>
      USER_STORE.getByName(route.userId).fetch(new Request(request, { headers, signal }))
    );
  },
  Effect.tapCause(() =>
    Effect.logWarning({
      component: "directory",
      operation: "routeBrowserSession",
      outcome: "unavailable",
    })
  ),
  Effect.catchCause(() => Effect.succeed(canonicalAdmissionUnavailable()))
);

export const currentMountedBinding = Effect.fn(
  function* (
    request: Request,
    environment: Partial<UserStoreBindings> & { BROWSER_ORIGIN: string }
  ) {
    if (!includesMountedSession(request)) return Option.none<Response>();
    const expected = request.headers.get(browserSessionBindingHeader);

    if (expected === null || expected === "") return Option.some(noAuthority());

    const reply = yield* routeBrowserSession(
      new Request(new URL("/web/session/binding", request.url), { headers: request.headers }),
      environment
    );

    if (!reply.ok) return Option.some(reply);

    const proof = yield* Effect.tryPromise(() => reply.json()).pipe(
      Effect.flatMap(
        Schema.decodeUnknownEffect(Schema.Struct({ binding: Schema.NullOr(Schema.String) }))
      )
    );

    return proof.binding === expected ? Option.none<Response>() : Option.some(noAuthority());
  },
  Effect.tapCause(() =>
    Effect.logWarning({
      component: "directory",
      operation: "currentMountedBinding",
      outcome: "unavailable",
    })
  ),
  Effect.catchCause(() => Effect.succeedSome(canonicalAdmissionUnavailable()))
);

export const reserveExternalEventRoute = Effect.fn(function* (
  directory: ExternalEventNamespace,
  route: typeof ExternalEventRoute.Type
) {
  const body = yield* Schema.encodeEffect(Schema.fromJsonString(ExternalEventRoute))(route);
  const issuedAt = yield* Clock.currentTimeMillis;

  const reply = yield* Effect.tryPromise((signal) =>
    directory.getByName(directoryName).fetch(externalReserveUrl, {
      method: "POST",
      headers: { [routeIssuedHeader]: String(issuedAt) },
      body,
      signal,
    })
  );

  if (reply.status !== noContentStatus) return yield* new DirectoryWriteUnavailable();
});

export const lookupExternalEventRoute = Effect.fn(function* (
  directory: ExternalEventNamespace,
  key: typeof ExternalEventKey.Type
) {
  const body = yield* Schema.encodeEffect(Schema.fromJsonString(ExternalEventKey))(key);

  const reply = yield* Effect.tryPromise((signal) =>
    directory.getByName(directoryName).fetch(externalLookupUrl, { method: "POST", body, signal })
  );

  if (reply.status === missingRouteStatus) return Option.none<typeof ExternalEventRoute.Type>();

  if (!reply.ok) return yield* new DirectoryWriteUnavailable();

  return Option.some(
    yield* Schema.decodeUnknownEffect(ExternalEventRoute)(
      yield* Effect.tryPromise(() => reply.json())
    )
  );
});

export const sendIngestionCapacity = Effect.fn(function* (
  directory: ExternalEventNamespace,
  command: typeof EmailCapacityCommand.Type,
  purpose: IngestionCapacity
) {
  const body = yield* Schema.encodeEffect(Schema.fromJsonString(EmailCapacityCommand))(command);

  return yield* Effect.tryPromise((signal) =>
    directory
      .getByName(directoryName)
      .fetch(purpose === "email" ? emailCapacityUrl : mediaCapacityUrl, {
        method: "POST",
        signal,
        body,
      })
  );
});
