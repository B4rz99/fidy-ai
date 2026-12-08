import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Clock, Effect, Option, Redacted, Schema } from "effect";
import type { Miniflare } from "miniflare";
import { expect } from "vitest";
import { StartedBrowserLoginPairing } from "../../src/core/browser-login/contract";
import { AuthenticatedAppPairing } from "../../src/shell/browser-login/contract";
import {
  browserSessionBindingHeader,
  browserSessionBindingPath,
} from "../../src/shell/browser-transport/contract";
import { appFixtureUsers, approvePairingAs, prepareFixtureUser } from "../app-login.test-fixture";
import { browserOrigins, productionTopology } from "../runtime/contract";
import { native, nativeBrowserPlatform } from "../user-store.test-fixture";

const api = `https://${productionTopology.ingress.hostname}`;

const alice = appFixtureUsers.alice;

const hardLifetimeMs = 7776000000;

const freshLifetimeMs = 600000;

type Method = "GET" | "POST" | "PATCH";

type RequestHeaders = Readonly<Record<string, string>>;

type TestRequest = Readonly<{
  method: Method;
  headers: RequestHeaders;
  body: Option.Option<unknown>;
}>;

type TestResponse = Awaited<ReturnType<Miniflare["dispatchFetch"]>>;

type AppCarrier = Readonly<{ authorization: string }>;

const read = (headers: RequestHeaders): TestRequest => ({
  method: "GET",
  headers,
  body: Option.none(),
});

const send = (method: Method, headers: RequestHeaders): TestRequest =>
  method === "GET" ? read(headers) : { method, headers, body: Option.some({}) };

const call = (
  runtime: Miniflare,
  path: string,
  { method, headers, body }: TestRequest
): Effect.Effect<TestResponse> =>
  native(() =>
    runtime.dispatchFetch(api + path, {
      method,
      headers: { "content-type": "application/json", "CF-Connecting-IP": "192.0.2.1", ...headers },
      body: Option.getOrUndefined(Option.map(body, (value) => JSON.stringify(value))),
    })
  );

const bearer = (session: string): AppCarrier => ({ authorization: "Bearer " + session });

const login = Effect.fn(function* (runtime: Miniflare) {
  const started = yield* call(runtime, "/app/pairings", {
    method: "POST",
    headers: {},
    body: Option.none(),
  });

  expect(started.status).toBe(200);

  const pairing = yield* Schema.decodeUnknownEffect(StartedBrowserLoginPairing)(
    yield* native(() => started.json())
  );

  expect((yield* approvePairingAs(runtime, alice.caller, pairing.publicCode)).ok).toBe(true);

  const redeemed = yield* call(runtime, "/app/pairings/redeem", {
    method: "POST",
    headers: {},
    body: Option.some(yield* Schema.encodeEffect(StartedBrowserLoginPairing)(pairing)),
  });

  expect(redeemed.status).toBe(200);
  expect(redeemed.headers.get("set-cookie")).toBe(null);
  expect(redeemed.headers.get("cache-control")).toBe("no-store");

  const { session } = yield* Schema.decodeUnknownEffect(AuthenticatedAppPairing)(
    yield* native(() => redeemed.json())
  );

  return Redacted.value(session);
});

const signedIn = Effect.gen(function* () {
  const runtime = yield* (yield* nativeBrowserPlatform)();

  yield* prepareFixtureUser(runtime, alice);

  return { runtime, session: yield* login(runtime) };
});

const userStore = (runtime: Miniflare): ReturnType<Miniflare["unsafeGetDurableObjectStorage"]> =>
  runtime.unsafeGetDurableObjectStorage("core", "UserStore", { name: alice.userId });

const exec = Effect.fn(function* (
  runtime: Miniflare,
  sql: string,
  ...params: Array<string | number>
) {
  return yield* native(() => userStore(runtime).then((storage) => storage.exec(sql, ...params)));
});

const canonicalReads = Effect.gen(function* () {
  const { runtime, session } = yield* signedIn;
  const user = yield* call(runtime, "/user", read(bearer(session)));

  expect(user.status).toBe(200);
  expect(yield* native(() => user.json())).toMatchObject({ data: { id: alice.userId } });
  expect((yield* call(runtime, "/categories", read(bearer(session)))).status).toBe(200);

  const preferences = yield* call(runtime, "/user/preferences", {
    method: "PATCH",
    headers: bearer(session),
    body: Option.some({ locale: "es-CO", timeZone: "America/New_York" }),
  });

  expect(preferences.status).toBe(200);
  expect(yield* native(() => preferences.json())).toMatchObject({
    data: { timeZone: "America/New_York" },
  });
});

const refusedAfter = Effect.fn(function* (
  change: (runtime: Miniflare, session: string) => Effect.Effect<unknown>
) {
  const { runtime, session } = yield* signedIn;

  expect((yield* call(runtime, "/user", read(bearer(session)))).status).toBe(200);
  yield* change(runtime, session);

  const statuses = yield* Effect.forEach(["/user", "/categories"], (path) =>
    Effect.map(call(runtime, path, read(bearer(session))), ({ status }) => ({ path, status }))
  );

  expect(statuses).toEqual([
    { path: "/user", status: 401 },
    { path: "/categories", status: 401 },
  ]);
}, Effect.scoped);

const idleExpiry = refusedAfter((runtime) =>
  Effect.flatMap(Clock.currentTimeMillis, (now) =>
    exec(runtime, "UPDATE web_sessions SET idle_expires_at_ms=?", now - 1)
  )
);

const hardExpiry = refusedAfter((runtime) =>
  Effect.gen(function* () {
    const created = (yield* Clock.currentTimeMillis) - hardLifetimeMs - 1;

    yield* exec(
      runtime,
      "UPDATE web_sessions SET created_at_ms=?,fresh_until_ms=?,idle_expires_at_ms=?,hard_expires_at_ms=?",
      created,
      created + freshLifetimeMs,
      created + hardLifetimeMs,
      created + hardLifetimeMs
    );

    const routes = yield* native(() =>
      runtime.unsafeGetDurableObjectStorage("core", "Directory", { name: "directory-v1" })
    );

    yield* native(() =>
      routes.exec("UPDATE session_routes SET hard_expires_at_ms=?", created + hardLifetimeMs)
    );
  })
);

const erasure = refusedAfter((runtime) =>
  exec(
    runtime,
    "INSERT INTO erasure_requests(id,user_id,state) VALUES('fixture-erasure',?,'pending')",
    alice.userId
  )
);

const browserCarrier = Effect.fn(function* (runtime: Miniflare, session: string) {
  const headers = { cookie: "__Host-fidy_session=" + session, origin: browserOrigins.production };
  const response = yield* call(runtime, browserSessionBindingPath, read(headers));

  const { binding } = yield* Schema.decodeUnknownEffect(Schema.Struct({ binding: Schema.String }))(
    yield* native(() => response.json())
  );

  return { ...headers, [browserSessionBindingHeader]: binding };
});

const consentChecked = [
  { path: "/user", method: "GET" },
  { path: "/categories", method: "GET" },
  { path: "/user/preferences", method: "PATCH" },
] as const;

const carriersAgree = Effect.fn(function* (runtime: Miniflare, session: string) {
  const cookie = yield* browserCarrier(runtime, session);

  const statuses = yield* Effect.forEach(consentChecked, ({ path, method }) =>
    Effect.all({
      path: Effect.succeed(path),
      app: Effect.map(call(runtime, path, send(method, bearer(session))), ({ status }) => status),
      browser: Effect.map(call(runtime, path, send(method, cookie)), ({ status }) => status),
    })
  );

  expect(statuses.map(({ path, browser }) => ({ path, status: browser }))).toEqual(
    statuses.map(({ path, app }) => ({ path, status: app }))
  );
});

const consentWithdrawal = Effect.gen(function* () {
  const { runtime, session } = yield* signedIn;

  yield* carriersAgree(runtime, session);

  yield* exec(
    runtime,
    "INSERT INTO consent_history(record_type,id,user_id,grant_record_id,session_id,occurred_at_ms) SELECT 'processing_withdrawal','fixture-withdrawal',user_id,'fixture-grant',id,? FROM web_sessions",
    yield* Clock.currentTimeMillis
  );

  yield* carriersAgree(runtime, session);

  const statuses = yield* Effect.forEach(consentChecked.slice(1), ({ path, method }) =>
    Effect.map(call(runtime, path, send(method, bearer(session))), ({ status }) => status)
  );

  expect(statuses).toEqual([401, 401]);
});

const logout = refusedAfter((runtime, session) =>
  Effect.gen(function* () {
    const revoked = yield* call(runtime, "/app/session/logout", {
      method: "POST",
      headers: bearer(session),
      body: Option.none(),
    });

    expect(revoked.status).toBe(204);
    expect(revoked.headers.get("set-cookie")).toBe(null);
  })
);

const browserOnly = [
  { path: browserSessionBindingPath, method: "GET" },
  { path: "/web/session/logout", method: "POST" },
  { path: "/web/subscription/payment-enrollments/availability", method: "GET" },
  { path: "/web/subscription/payment-enrollments/prepare", method: "POST" },
  { path: "/web/hosted-turns", method: "POST" },
  { path: "/web/privacy/erasure", method: "POST" },
] as const;

const cookieOnlyRoutes = Effect.gen(function* () {
  const { runtime, session } = yield* signedIn;
  const claimedBrowser = { ...bearer(session), origin: browserOrigins.production };

  const bare = yield* Effect.forEach(browserOnly, ({ path, method }) =>
    Effect.map(call(runtime, path, send(method, bearer(session))), ({ status }) => ({
      path,
      status,
    }))
  );

  expect(bare).toEqual(browserOnly.map(({ path }) => ({ path, status: 403 })));

  const claimed = yield* Effect.forEach(browserOnly, ({ path, method }) =>
    Effect.map(call(runtime, path, send(method, claimedBrowser)), ({ status }) => status)
  );

  expect(claimed).toEqual([200, 204, 401, 401, 401, 401]);

  const binding = yield* call(runtime, browserSessionBindingPath, read(claimedBrowser));

  expect(yield* native(() => binding.json())).toEqual({ binding: null });
  expect((yield* call(runtime, "/user", read(bearer(session)))).status).toBe(200);
});

const appPathsRefuseBrowserCarriers = Effect.gen(function* () {
  const { runtime, session } = yield* signedIn;
  const cookie = { cookie: "__Host-fidy_session=" + session };
  const appPaths = ["/app/pairings", "/app/pairings/redeem", "/app/session/logout"];

  const statuses = yield* Effect.forEach(appPaths, (path) =>
    Effect.all([
      Effect.map(
        call(runtime, path, send("POST", { origin: browserOrigins.production })),
        ({ status }) => status
      ),
      Effect.map(call(runtime, path, send("POST", cookie)), ({ status }) => status),
    ])
  );

  expect(statuses).toEqual(appPaths.map(() => [403, 403]));

  const mixed = yield* call(runtime, "/user", read({ ...bearer(session), ...cookie }));

  expect(mixed.status).toBe(401);
  expect((yield* call(runtime, "/user", read(bearer(session)))).status).toBe(200);
});

const PATPairing = Schema.Struct({
  pairingId: Schema.String,
  publicCode: Schema.String,
  privateDeviceCode: Schema.String,
});

type BatchReply = Readonly<{ status: number; body: unknown }>;

const patManagementRefused = Effect.gen(function* () {
  const { runtime, session } = yield* signedIn;

  const started = yield* call(runtime, "/pat-pairings", {
    method: "POST",
    headers: {},
    body: Option.some({ recipientLabel: "CLI", scopes: ["read"], lifetimeDays: 7 }),
  });

  expect(started.status).toBe(200);

  const pairing = yield* Schema.decodeUnknownEffect(PATPairing)(
    yield* native(() => started.json())
  );

  const batch = (operation: string, payload: unknown): Effect.Effect<BatchReply> =>
    Effect.map(
      call(runtime, "/operations/atomic-batch", {
        method: "POST",
        headers: bearer(session),
        body: Option.some({
          calls: [
            { callId: "816551ab-a25e-4167-b87c-f7cc68890161", operation, input: { payload } },
          ],
        }),
      }),
      (response) => response
    ).pipe(
      Effect.flatMap((response) =>
        Effect.map(
          native(() => response.json()),
          (body) => ({ status: response.status, body })
        )
      )
    );

  const children = yield* Effect.all([
    batch("pats.inspectPATPairing", { publicCode: pairing.publicCode }),
    batch("pats.approvePATPairing", { pairingId: pairing.pairingId }),
  ]);

  expect(children).toEqual(
    ["pats.inspectPATPairing", "pats.approvePATPairing"].map((operation) => ({
      status: 400,
      body: {
        error: {
          code: "scope_missing",
          message: "This caller cannot invoke the child operation.",
          failedCallIndex: 0,
          operation,
          fields: [],
        },
        next: [],
      },
    }))
  );
  expect((yield* call(runtime, "/pats", read(bearer(session)))).status).toBe(403);

  const claim = yield* call(runtime, "/pat-pairings/claim", {
    method: "POST",
    headers: {},
    body: Option.some({
      pairingId: pairing.pairingId,
      privateDeviceCode: pairing.privateDeviceCode,
    }),
  });

  expect(claim.status).toBe(202);
});

const fixtureSeamAbsent = Effect.gen(function* () {
  const runtime = yield* (yield* nativeBrowserPlatform)();
  const seams = ["/approve", "/fixtures/approve", "/app/fixtures/login"];

  const statuses = yield* Effect.forEach(seams, (path) =>
    Effect.map(call(runtime, path, send("POST", {})), ({ status }) => status)
  );

  expect(statuses).toEqual([404, 404, 404]);
});

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  test.effect(
    "an app bearer WebSession reads and mutates through canonical operations like the cookie",
    () => canonicalReads
  );
  test.effect("an app bearer stops authorizing after its idle deadline", () => idleExpiry);
  test.effect("an app bearer stops authorizing after its hard deadline", () => hardExpiry);
  test.effect("an app bearer stops authorizing once erasure is requested", () => erasure);
  test.effect("an app bearer stops authorizing after Consent withdrawal", () => consentWithdrawal);
  test.effect("app logout revokes the WebSession server-side", () => logout);
  test.effect("cookie-only browser routes refuse an app bearer", () => cookieOnlyRoutes);
  test.effect("app login paths refuse browser carriers", () => appPathsRefuseBrowserCarriers);
  test.effect(
    "an app bearer cannot manage PATs or approve CLI pairings",
    () => patManagementRefused
  );
  test.effect("the public Worker has no fixture login seam", () => fixtureSeamAbsent);
});
