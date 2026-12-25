import { BunFileSystem, BunRuntime } from "@effect/platform-bun";
import { Effect, Layer, Option, Schema } from "effect";
import type { Miniflare } from "miniflare";
import {
  answerPairingAs,
  appFixtureNames,
  appFixtureUsers,
  fixtureLedgers,
  linkFixtureProviders,
  numberAnswers,
  prepareFixtureUser,
  seedFixtureLedger,
} from "../apps/server/src/web-session/app-login.test-fixture";
import { productionTopology } from "../apps/server/src/runtime/runtime-contract";
import { appProviderReturn } from "../apps/server/src/client";
import { appleAppAudience } from "../apps/server/src/provider-authentication/declarations";
import { BrowserLoginPublicCode } from "../apps/server/src/browser-login/model.pure";
import { appleIdentityTokenUrl } from "../apps/server/src/directory/oidc-issuers.test-fixture";
import { resetRuntime } from "../apps/server/src/test-support/runtime-pool";
import { native } from "../apps/server/src/test-support/user-store.test-fixture";
import { BrowserRuntime } from "./dev-browser-api";

const noContent = 204;

const defaultApiPort = 4176;

const defaultFixturePort = 4177;

const ApprovalRequest = Schema.Struct({
  publicCode: BrowserLoginPublicCode,
  as: Schema.Literals(appFixtureNames),
  answer: Schema.optionalKey(Schema.Literals(numberAnswers)),
});

const SeedRequest = Schema.Struct({
  as: Schema.Literals(appFixtureNames),
  ledger: Schema.Literals(fixtureLedgers),
});

const port = (name: string, fallback: number): number =>
  Option.fromNullishOr(Bun.env[name]).pipe(
    Option.map(Number),
    Option.getOrElse(() => fallback)
  );

export const forward = Effect.fn(function* (runtime: Miniflare, request: Request) {
  const url = new URL(request.url);
  const headers = new Headers(request.headers);
  headers.delete("host");
  headers.set("cf-connecting-ip", "127.0.0.1");
  const body = request.body === null ? undefined : yield* native(() => request.arrayBuffer());

  const response = yield* native(() =>
    runtime.dispatchFetch(
      `https://${productionTopology.ingress.hostname}${url.pathname}${url.search}`,
      {
        method: request.method,
        headers: Object.fromEntries(headers),
        body,
        redirect: "manual",
      }
    )
  );

  return new Response(response.body, { status: response.status, headers: response.headers });
});

const approve = Effect.fn(function* (runtime: Miniflare, body: unknown) {
  const approval = Schema.decodeUnknownOption(ApprovalRequest)(body);

  if (Option.isNone(approval)) return new Response(null, { status: 400 });
  const { publicCode, as, answer = "matching" } = approval.value;

  const response = yield* answerPairingAs(runtime, appFixtureUsers[as].caller, {
    publicCode,
    answer,
  });

  return new Response(null, { status: response.ok ? noContent : response.status });
});

const seed = Effect.fn(function* (runtime: Miniflare, body: unknown) {
  const request = Schema.decodeUnknownOption(SeedRequest)(body);

  if (Option.isNone(request)) return new Response(null, { status: 400 });
  const { as, ledger } = request.value;
  yield* seedFixtureLedger(runtime, appFixtureUsers[as], ledger);

  return new Response(null, { status: noContent });
});

const prepareUsers = (runtime: Miniflare): Effect.Effect<void> =>
  Effect.forEach(
    Object.values(appFixtureUsers),
    (user) =>
      Effect.andThen(prepareFixtureUser(runtime, user), linkFixtureProviders(runtime, user)),
    { discard: true }
  );

const reset = Effect.fn(function* (runtime: Miniflare) {
  if (!(yield* resetRuntime(runtime))) return new Response(null, { status: 503 });
  yield* prepareUsers(runtime);

  return new Response(null, { status: noContent });
});

const fixtureRoutes = { "/approve": approve, "/reset": reset, "/seed": seed } as const;

const fixtureProviders = {
  "accounts.google.com": "google",
  "login.microsoftonline.com": "microsoft",
};

const providerCookie = /^__Host-fidy_(google|microsoft)=([^;]*).*$/u;

const providerPage = /^\/providers\/(google|microsoft|apple)(\/approve)?$/u;

const fixtureIdentities = ["alice", "bob", "new", "deny"] as const;

const identityLabel: Readonly<Record<(typeof fixtureIdentities)[number], string>> = {
  alice: "Continuar como alice",
  bob: "Continuar como bob",
  new: "Continuar como persona nueva",
  deny: "Rechazar",
};

const originAt = (request: Request, port: number): string =>
  `http://${new URL(request.url).hostname}:${port}`;

export const forwardApp = Effect.fn(function* (
  runtime: Miniflare,
  request: Request,
  fixturePort: number
) {
  const headers = new Headers(request.headers);
  const cookie = headers.get("cookie");

  if (cookie !== null) headers.set("cookie", cookie.replaceAll("fidy_dev_", "__Host-fidy_"));

  const response = yield* forward(runtime, new Request(request, { headers }));
  const location = URL.parse(response.headers.get("location") ?? "");
  const provider = Object.entries(fixtureProviders).find(([host]) => host === location?.hostname);

  if (location === null || provider === undefined) return response;

  const redirected = new Headers(response.headers);
  redirected.set(
    "location",
    `${originAt(request, fixturePort)}/providers/${provider[1]}${location.search}`
  );
  redirected.set(
    "set-cookie",
    (response.headers.get("set-cookie") ?? "").replace(
      providerCookie,
      "fidy_dev_$1=$2; Path=/; HttpOnly; SameSite=Lax"
    )
  );

  return new Response(null, { status: response.status, headers: redirected });
});

const escaped = (value: string): string => encodeURIComponent(value);

const providerChoice = (url: URL, provider: string): Response => {
  const links = fixtureIdentities.map((identity) => {
    const approval = new URL(`/providers/${provider}/approve${url.search}`, url.origin);
    approval.searchParams.set("as", identity);

    return `<p><a href="${approval.pathname}${approval.search}">${identityLabel[identity]}</a></p>`;
  });

  return new Response(
    `<!doctype html><html lang="es"><meta name="viewport" content="width=device-width"><title>Proveedor de prueba</title><body style="font:20px system-ui;padding:24px"><h1>Proveedor de prueba</h1>${links.join("")}</body></html>`,
    { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } }
  );
};

type FixtureIdentity = Readonly<{ subject: string; scenario: "valid" | "deny" }>;

const subjectOf = (identity: string, state: string): FixtureIdentity => {
  if (identity === "deny") return { subject: "deny", scenario: "deny" };

  if (identity === "new") return { subject: `new-${state}`, scenario: "valid" };

  const user = Object.entries(appFixtureUsers).find(([name]) => name === identity);

  return { subject: user === undefined ? identity : user[1].subject, scenario: "valid" };
};

const providerApproval = (url: URL, provider: string, apiOrigin: string): Response => {
  const state = url.searchParams.get("state") ?? "";
  const { subject, scenario } = subjectOf(url.searchParams.get("as") ?? "", state);
  const callback = new URL(`/providers/${provider}/callback`, apiOrigin);
  callback.search = new URLSearchParams({
    state,
    code: `${url.searchParams.get("nonce") ?? ""}.${escaped(subject)}.${scenario}`,
  }).toString();

  return new Response(null, {
    status: 303,
    headers: { location: callback.href, "cache-control": "no-store" },
  });
};

type FixtureProvider = Readonly<{
  fetch: (url: string, init: Readonly<{ method: string; body: string }>) => Promise<Response>;
}>;

const appleApproval = Effect.fn(function* (runtime: Miniflare, url: URL) {
  const nonce = url.searchParams.get("nonce") ?? "";
  const { subject, scenario } = subjectOf(url.searchParams.get("as") ?? "", nonce);
  const returned = new URL(appProviderReturn);

  const { FIXTURE_PROVIDER } = yield* native(() =>
    runtime.getBindings<{ FIXTURE_PROVIDER: FixtureProvider }>("core")
  );

  const minted = yield* native(() =>
    FIXTURE_PROVIDER.fetch(appleIdentityTokenUrl, {
      method: "POST",
      body: JSON.stringify({
        nonce,
        subject,
        audience: appleAppAudience,
        scenario: scenario === "deny" ? "audience" : "valid",
      }),
    })
  );

  returned.searchParams.set("identity_token", yield* native(() => minted.text()));

  return new Response(null, {
    status: 303,
    headers: { location: returned.href, "cache-control": "no-store" },
  });
});

const providerFixture = (request: Request, apiPort: number): Option.Option<Response> => {
  const url = new URL(request.url);
  const match = providerPage.exec(url.pathname);

  if (request.method !== "GET" || match === null) return Option.none();

  const [, provider = "google", approval] = match;

  return Option.some(
    approval === undefined
      ? providerChoice(url, provider)
      : providerApproval(url, provider, originAt(request, apiPort))
  );
};

export const fixture = Effect.fn(function* (runtime: Miniflare, request: Request, apiPort: number) {
  const url = new URL(request.url);

  if (request.method === "GET" && url.pathname === "/providers/apple/approve") {
    return yield* appleApproval(runtime, url);
  }

  const page = providerFixture(request, apiPort);

  if (Option.isSome(page)) return page.value;

  const route = Option.fromNullishOr(
    Object.entries(fixtureRoutes).find(([path]) => path === url.pathname)
  );

  if (request.method !== "POST" || request.headers.has("origin") || Option.isNone(route)) {
    return new Response(null, { status: 403 });
  }

  const [, handle] = route.value;

  return yield* handle(runtime, yield* native(() => request.json()));
});

type Served = ReturnType<typeof Bun.serve>;

const loopback = Effect.gen(function* () {
  const runtime = yield* BrowserRuntime;
  yield* prepareUsers(runtime);
  const run = Effect.runPromiseWith(yield* Effect.context<never>());

  const api: Served = Bun.serve({
    hostname: "127.0.0.1",
    port: port("FIDY_APP_API_PORT", defaultApiPort),
    fetch: (request) => run(forwardApp(runtime, request, fixtures.port ?? defaultFixturePort)),
  });

  const fixtures: Served = Bun.serve({
    hostname: "127.0.0.1",
    port: port("FIDY_APP_FIXTURE_PORT", defaultFixturePort),
    fetch: (request) => run(fixture(runtime, request, api.port ?? defaultApiPort)),
  });

  yield* Effect.addFinalizer(() =>
    native(() => Promise.all([fixtures.stop(true), api.stop(true)]))
  );

  const users = Object.fromEntries(
    Object.entries(appFixtureUsers).map(([name, user]) => [name, user.userId])
  );

  const ready = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
    api: `http://127.0.0.1:${api.port}`,
    fixtures: `http://127.0.0.1:${fixtures.port}`,
    users,
  });

  process.stdout.write(ready + "\n");

  return yield* Effect.never;
});

if (import.meta.main) {
  BunRuntime.runMain(
    loopback.pipe(
      Effect.scoped,
      Effect.provide(BrowserRuntime.layer.pipe(Layer.provideMerge(BunFileSystem.layer)))
    )
  );
}
