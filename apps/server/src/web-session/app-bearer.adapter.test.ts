import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Clock, Effect, Option, Redacted, Schema } from "effect";
import type { Miniflare } from "miniflare";
import { expect } from "vitest";
import { StartedBrowserLoginPairing } from "~/browser-login/model.pure";
import { StartedPATPairing } from "~/tokens/model.pure";
import {
  browserSessionBindingHeader,
  browserSessionBindingPath,
} from "~/browser-transport/declarations";
import { logoutEverywherePath } from "./declarations";
import {
  type FixtureUser,
  appBearerAs,
  appFixtureUsers,
  approvePairingAs,
  prepareFixtureUser,
} from "./app-login.test-fixture";
import { browserOrigins, productionTopology } from "~/runtime/runtime-contract";
import { native, nativeBrowserPlatform } from "~/test-support/user-store.test-fixture";

const api = `https://${productionTopology.ingress.hostname}`;

const alice = appFixtureUsers.alice;

const bob = appFixtureUsers.bob;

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
      body: body.pipe(
        Option.map((value) => JSON.stringify(value)),
        Option.getOrUndefined
      ),
    })
  );

const bearer = (session: string): AppCarrier => ({ authorization: "Bearer " + session });

const signedIn = Effect.gen(function* () {
  const runtime = yield* (yield* nativeBrowserPlatform)();

  yield* prepareFixtureUser(runtime, alice);

  return { runtime, session: yield* appBearerAs(runtime, alice) };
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

const retriedRecording = Effect.gen(function* () {
  const { runtime, session } = yield* signedIn;

  const record = Effect.fnUntraced(function* (retryKey: string) {
    const response = yield* call(runtime, "/transactions", {
      method: "POST",
      headers: { ...bearer(session), "Fidy-Retry-Key": retryKey },
      body: Option.some({
        money: { amount: "8000", currency: "COP" },
        direction: "outflow",
        occurredAt: "2023-10-01T00:00:00.000Z",
      }),
    });

    return { status: response.status, body: yield* native(() => response.json()) };
  });

  const first = yield* record("attempt-1");

  expect(first.status).toBe(201);
  expect(yield* record("attempt-1")).toEqual(first);
  expect(yield* exec(runtime, "SELECT count(*) AS recorded FROM transactions")).toEqual([
    { recorded: 1 },
  ]);

  yield* record("attempt-2");

  expect(yield* exec(runtime, "SELECT count(*) AS recorded FROM transactions")).toEqual([
    { recorded: 2 },
  ]);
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

const appSessionRefusedAsCookie = Effect.gen(function* () {
  const { runtime, session } = yield* signedIn;
  const cookie = { cookie: "__Host-fidy_session=" + session, origin: browserOrigins.production };

  const binding = yield* call(runtime, browserSessionBindingPath, read(cookie));

  expect(binding.status).toBe(401);
  expect((yield* call(runtime, "/user", read(bearer(session)))).status).toBe(200);
});

const browserLogin = Effect.fn(function* (runtime: Miniflare, user: FixtureUser = alice) {
  const browser = { origin: browserOrigins.production };
  const started = yield* call(runtime, "/web/pairings", { ...read(browser), method: "POST" });

  expect(started.status).toBe(200);

  const proof: unknown = yield* native(() => started.json());
  const pairing = yield* Schema.decodeUnknownEffect(StartedBrowserLoginPairing)(proof);

  expect((yield* approvePairingAs(runtime, user.caller, pairing.publicCode)).ok).toBe(true);

  const redeemed = yield* call(runtime, "/web/pairings/redeem", {
    method: "POST",
    headers: browser,
    body: Option.some(proof),
  });

  expect(redeemed.status).toBe(200);

  const [cookie = ""] = (redeemed.headers.get("set-cookie") ?? "").split(";");

  return { ...browser, cookie };
});

const browserSessionRefusedAsBearer = Effect.gen(function* () {
  const runtime = yield* (yield* nativeBrowserPlatform)();

  yield* prepareFixtureUser(runtime, alice);

  const browser = yield* browserLogin(runtime);

  const replayed = bearer(browser.cookie.replace("__Host-fidy_session=", ""));

  const replays = [
    { path: "/user", method: "GET" },
    { path: "/user/preferences", method: "PATCH" },
    { path: "/app/session/logout", method: "POST" },
  ] as const;

  const statuses = yield* Effect.forEach(replays, ({ path, method }) =>
    Effect.map(call(runtime, path, send(method, replayed)), ({ status }) => status)
  );

  expect(statuses).toEqual([401, 401, 401]);
  expect((yield* call(runtime, browserSessionBindingPath, read(browser))).status).toBe(200);
});

const consentChecked = [
  { path: "/user", method: "GET" },
  { path: "/categories", method: "GET" },
  { path: "/user/preferences", method: "PATCH" },
] as const;

const consentStatuses = (
  runtime: Miniflare,
  session: string,
  checked: ReadonlyArray<(typeof consentChecked)[number]>
): Effect.Effect<ReadonlyArray<number>> =>
  Effect.forEach(checked, ({ path, method }) =>
    Effect.map(call(runtime, path, send(method, bearer(session))), ({ status }) => status)
  );

const consentWithdrawal = Effect.gen(function* () {
  const { runtime, session } = yield* signedIn;

  expect(yield* consentStatuses(runtime, session, consentChecked)).toEqual([200, 200, 400]);

  yield* exec(
    runtime,
    "INSERT INTO consent_history(record_type,id,user_id,grant_record_id,session_id,occurred_at_ms) SELECT 'processing_withdrawal','fixture-withdrawal',user_id,'fixture-grant',id,? FROM web_sessions",
    yield* Clock.currentTimeMillis
  );

  expect(yield* consentStatuses(runtime, session, consentChecked.slice(1))).toEqual([401, 401]);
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

const BindingResponse = Schema.Struct({ binding: Schema.NullOr(Schema.String) });

const bindingOf = Effect.fn(function* (runtime: Miniflare, browser: RequestHeaders) {
  const response = yield* call(runtime, browserSessionBindingPath, read(browser));

  const body: unknown = yield* native(() => response.json());

  return (yield* Schema.decodeUnknownEffect(BindingResponse)(body).pipe(Effect.orDie)).binding;
});

const logoutEverywhere = refusedAfter((runtime) =>
  Effect.gen(function* () {
    const browser = yield* browserLogin(runtime);
    const binding = (yield* bindingOf(runtime, browser)) ?? "";

    const revoked = yield* call(
      runtime,
      logoutEverywherePath,
      send("POST", { ...browser, [browserSessionBindingHeader]: binding })
    );

    expect(revoked.status).toBe(204);
    expect(revoked.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(yield* bindingOf(runtime, browser)).toBe(null);
  }).pipe(Effect.orDie)
);

const logoutEverywhereRefusesForgedRequests = Effect.gen(function* () {
  const { runtime, session } = yield* signedIn;
  const browser = yield* browserLogin(runtime);
  const binding = (yield* bindingOf(runtime, browser)) ?? "";
  const cookie = { cookie: browser.cookie };

  const forged = [
    browser,
    { ...browser, [browserSessionBindingHeader]: "forged" },
    { ...cookie, [browserSessionBindingHeader]: binding },
    { ...cookie, origin: "https://attacker.example", [browserSessionBindingHeader]: binding },
  ];

  const statuses = yield* Effect.forEach(forged, (headers) =>
    Effect.map(call(runtime, logoutEverywherePath, send("POST", headers)), ({ status }) => status)
  );

  expect(statuses).toEqual([401, 401, 403, 403]);
  expect(yield* bindingOf(runtime, browser)).toBe(binding);
  expect((yield* call(runtime, "/user", read(bearer(session)))).status).toBe(200);
}).pipe(Effect.orDie);

const logoutEverywhereKeepsOtherUsers = Effect.gen(function* () {
  const { runtime, session } = yield* signedIn;

  yield* prepareFixtureUser(runtime, bob);

  const bobSession = yield* appBearerAs(runtime, bob);
  const aliceBrowser = yield* browserLogin(runtime, alice);
  const bobBrowser = yield* browserLogin(runtime, bob);
  const aliceBinding = yield* bindingOf(runtime, aliceBrowser);
  const bobBinding = (yield* bindingOf(runtime, bobBrowser)) ?? "";

  const revoked = yield* call(
    runtime,
    logoutEverywherePath,
    send("POST", { ...bobBrowser, [browserSessionBindingHeader]: bobBinding })
  );

  expect(revoked.status).toBe(204);
  expect(yield* bindingOf(runtime, bobBrowser)).toBe(null);
  expect((yield* call(runtime, "/user", read(bearer(bobSession)))).status).toBe(401);
  expect(yield* bindingOf(runtime, aliceBrowser)).toBe(aliceBinding);
  expect((yield* call(runtime, "/user", read(bearer(session)))).status).toBe(200);
}).pipe(Effect.orDie);

const browserOnly = [
  { path: browserSessionBindingPath, method: "GET" },
  { path: "/web/session/logout", method: "POST" },
  { path: logoutEverywherePath, method: "POST" },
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

  expect(claimed).toEqual([200, 204, 401, 401, 401, 401, 401]);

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

type BatchReply = Readonly<{ status: number; body: unknown }>;

const patManagementRefused = Effect.gen(function* () {
  const { runtime, session } = yield* signedIn;

  const started = yield* call(runtime, "/pat-pairings", {
    method: "POST",
    headers: {},
    body: Option.some({ recipientLabel: "CLI", scopes: ["read"], lifetimeDays: 7 }),
  });

  expect(started.status).toBe(200);

  const pairing = yield* Schema.decodeUnknownEffect(StartedPATPairing)(
    yield* native(() => started.json())
  );

  const batch = (operation: string, payload: unknown): Effect.Effect<BatchReply> =>
    call(runtime, "/operations/atomic-batch", {
      method: "POST",
      headers: bearer(session),
      body: Option.some({
        calls: [{ callId: "816551ab-a25e-4167-b87c-f7cc68890161", operation, input: { payload } }],
      }),
    }).pipe(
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
      privateDeviceCode: Redacted.value(pairing.privateDeviceCode),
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
  test.effect(
    "an app bearer that repeats a Fidy-Retry-Key records its Transaction once",
    () => retriedRecording
  );
  test.effect("an app bearer stops authorizing after its idle deadline", () => idleExpiry);
  test.effect("an app bearer stops authorizing after its hard deadline", () => hardExpiry);
  test.effect("an app bearer stops authorizing once erasure is requested", () => erasure);
  test.effect("an app bearer stops authorizing after Consent withdrawal", () => consentWithdrawal);
  test.effect("app logout revokes the WebSession server-side", () => logout);
  test.effect("web logout everywhere ends the app's WebSession", () => logoutEverywhere);
  test.effect(
    "web logout everywhere refuses a missing binding or foreign Origin without revoking",
    () => logoutEverywhereRefusesForgedRequests
  );
  test.effect(
    "web logout everywhere ends only the caller's WebSessions",
    () => logoutEverywhereKeepsOtherUsers
  );
  test.effect("cookie-only browser routes refuse an app bearer", () => cookieOnlyRoutes);

  test.effect(
    "an app-issued WebSession is refused as a browser cookie",
    () => appSessionRefusedAsCookie
  );
  test.effect(
    "a browser-issued WebSession is refused as an app bearer",
    () => browserSessionRefusedAsBearer
  );
  test.effect("app login paths refuse browser carriers", () => appPathsRefuseBrowserCarriers);
  test.effect(
    "an app bearer cannot manage PATs or approve CLI pairings",
    () => patManagementRefused
  );
  test.effect("the public Worker has no fixture login seam", () => fixtureSeamAbsent);
});
