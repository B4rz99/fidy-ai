import { BunFileSystem, BunRuntime } from "@effect/platform-bun";
import { Effect, Layer, Option, Schema, type Scope } from "effect";
import { SecureRandom } from "effect/crypto";
import type { Miniflare } from "miniflare";
import {
  type AppFixtureUser,
  appFixtureNames,
  appFixtureUsers,
  approvePairingAs,
  fixtureLedgers,
  linkFixtureProviders,
  prepareFixtureUser,
  seedFixtureLedger,
} from "../apps/server/src/web-session/app-login.test-fixture";
import { productionTopology } from "../apps/server/src/runtime/runtime-contract";
import { BrowserLoginPublicCode } from "../apps/server/src/browser-login/model.pure";
import { native } from "../apps/server/src/test-support/user-store.test-fixture";
import { BrowserRuntime } from "./dev-browser-api";

const noContent = 204;

const defaultApiPort = 4176;

const defaultFixturePort = 4177;

const ApprovalRequest = Schema.Struct({
  publicCode: BrowserLoginPublicCode,
  as: Schema.Literals(appFixtureNames),
});

const SeedRequest = Schema.Struct({
  as: Schema.Literals(appFixtureNames),
  ledger: Schema.Literals(fixtureLedgers),
});

type FixtureName = (typeof appFixtureNames)[number];

type World = Readonly<{
  users: Readonly<Record<FixtureName, AppFixtureUser>>;
  visitor: string;
  strangers: string;
}>;

const defaultWorld: World = { users: appFixtureUsers, visitor: "127.0.0.1", strangers: "" };

const port = (name: string, fallback: number): number =>
  Option.fromNullishOr(Bun.env[name]).pipe(
    Option.map(Number),
    Option.getOrElse(() => fallback)
  );

export const forward = Effect.fn(function* (runtime: Miniflare, request: Request, visitor: string) {
  const url = new URL(request.url);
  const headers = new Headers(request.headers);
  headers.delete("host");
  headers.set("cf-connecting-ip", visitor);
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

const approve = Effect.fn(function* (runtime: Miniflare, body: unknown, world: World) {
  const approval = Schema.decodeUnknownOption(ApprovalRequest)(body);

  if (Option.isNone(approval)) return new Response(null, { status: 400 });
  const { publicCode, as } = approval.value;
  const response = yield* approvePairingAs(runtime, world.users[as].caller, publicCode);

  return new Response(null, { status: response.ok ? noContent : response.status });
});

const seed = Effect.fn(function* (runtime: Miniflare, body: unknown, world: World) {
  const request = Schema.decodeUnknownOption(SeedRequest)(body);

  if (Option.isNone(request)) return new Response(null, { status: 400 });
  const { as, ledger } = request.value;
  yield* seedFixtureLedger(runtime, world.users[as], ledger);

  return new Response(null, { status: noContent });
});

const fixtureRoutes = { "/approve": approve, "/seed": seed } as const;

const fixtureProviders = {
  "accounts.google.com": "google",
  "login.microsoftonline.com": "microsoft",
};

const providerCookie = /^__Host-fidy_(google|microsoft)=([^;]*).*$/u;

const providerPage = /^\/providers\/(google|microsoft)(\/approve)?$/u;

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
  { fixturePort, visitor }: Readonly<{ fixturePort: number; visitor: string }>
) {
  const headers = new Headers(request.headers);
  const cookie = headers.get("cookie");

  if (cookie !== null) headers.set("cookie", cookie.replaceAll("fidy_dev_", "__Host-fidy_"));

  const response = yield* forward(runtime, new Request(request, { headers }), visitor);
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

const subjectOf = (identity: string, state: string, world: World): FixtureIdentity => {
  if (identity === "deny") return { subject: "deny", scenario: "deny" };

  if (identity === "new") return { subject: `new-${state}`, scenario: "valid" };

  const user = Object.entries(world.users).find(([name]) => name === identity);

  return {
    subject: user === undefined ? identity + world.strangers : user[1].subject,
    scenario: "valid",
  };
};

const providerApproval = (
  url: URL,
  provider: string,
  { apiOrigin, world }: Readonly<{ apiOrigin: string; world: World }>
): Response => {
  const state = url.searchParams.get("state") ?? "";
  const { subject, scenario } = subjectOf(url.searchParams.get("as") ?? "", state, world);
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

const providerFixture = (
  request: Request,
  apiPort: number,
  world: World
): Option.Option<Response> => {
  const url = new URL(request.url);
  const match = providerPage.exec(url.pathname);

  if (request.method !== "GET" || match === null) return Option.none();

  const [, provider = "google", approval] = match;

  return Option.some(
    approval === undefined
      ? providerChoice(url, provider)
      : providerApproval(url, provider, { apiOrigin: originAt(request, apiPort), world })
  );
};

type FixtureServer = Readonly<{
  apiPort: number;
  world: World;
  openWorld: Effect.Effect<Response, never, Scope.Scope | SecureRandom.SecureRandom>;
}>;

const worldsPath = "/worlds";

export const fixture = Effect.fn(function* (
  runtime: Miniflare,
  request: Request,
  { apiPort, world, openWorld }: FixtureServer
) {
  const page = providerFixture(request, apiPort, world);

  if (Option.isSome(page)) return page.value;

  const path = new URL(request.url).pathname;
  const route = Option.fromNullishOr(Object.entries(fixtureRoutes).find(([name]) => name === path));

  if (request.method !== "POST" || request.headers.has("origin")) {
    return new Response(null, { status: 403 });
  }

  if (path === worldsPath) return yield* openWorld;

  if (Option.isNone(route)) return new Response(null, { status: 403 });

  const [, handle] = route.value;

  return yield* handle(runtime, yield* native(() => request.json()), world);
});

type Served = ReturnType<typeof Bun.serve>;

type WorldPorts = Readonly<{ api: number; fixtures: number }>;

const prepareWorld = (runtime: Miniflare, world: World): Effect.Effect<void> =>
  Effect.forEach(
    Object.values(world.users),
    (user) =>
      Effect.andThen(prepareFixtureUser(runtime, user), linkFixtureProviders(runtime, user)),
    { concurrency: appFixtureNames.length, discard: true }
  );

const worldUser = (name: FixtureName, tag: string, userId: string): AppFixtureUser => ({
  userId,
  caller: `CO.${name}${tag}`,
  subject: `fixture-${name}-${tag}`,
});

const visitorGroups = 3;

const visitorGroupLength = 4;

const visitorOf = (tag: string): string =>
  "fd00::" +
  Array.from({ length: visitorGroups }, (_, index) =>
    tag.slice(index * visitorGroupLength, (index + 1) * visitorGroupLength)
  ).join(":");

const freshWorld = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const tag = (yield* random.uuidV4()).replaceAll("-", "");

  const world: World = {
    users: {
      alice: worldUser("alice", tag, yield* random.uuidV4()),
      bob: worldUser("bob", tag, yield* random.uuidV4()),
    },
    visitor: visitorOf(tag),
    strangers: `-${tag}`,
  };

  return world;
}).pipe(Effect.orDie);

const announce = (api: Served, fixtures: Served, world: World): Effect.Effect<string> =>
  Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
    api: `http://127.0.0.1:${api.port}`,
    fixtures: `http://127.0.0.1:${fixtures.port}`,
    users: Object.fromEntries(
      Object.entries(world.users).map(([name, user]) => [name, user.userId])
    ),
  }).pipe(Effect.orDie);

const serveWorld: (
  runtime: Miniflare,
  world: World,
  ports: WorldPorts
) => Effect.Effect<string, never, Scope.Scope | SecureRandom.SecureRandom> = Effect.fn(
  function* (runtime, world, ports) {
    const run = Effect.runPromiseWith(
      yield* Effect.context<Scope.Scope | SecureRandom.SecureRandom>()
    );

    const openWorld = Effect.gen(function* () {
      const next = yield* freshWorld;
      yield* prepareWorld(runtime, next);
      const ready = yield* serveWorld(runtime, next, { api: 0, fixtures: 0 });

      return new Response(ready, { headers: { "content-type": "application/json" } });
    });

    const api: Served = Bun.serve({
      hostname: "127.0.0.1",
      port: ports.api,
      fetch: (request) =>
        run(
          forwardApp(runtime, request, {
            fixturePort: fixtures.port ?? defaultFixturePort,
            visitor: world.visitor,
          })
        ),
    });

    const fixtures: Served = Bun.serve({
      hostname: "127.0.0.1",
      port: ports.fixtures,
      fetch: (request) =>
        run(fixture(runtime, request, { apiPort: api.port ?? defaultApiPort, world, openWorld })),
    });

    yield* Effect.addFinalizer(() =>
      native(() => Promise.all([fixtures.stop(true), api.stop(true)]))
    );

    return yield* announce(api, fixtures, world);
  }
);

const loopback = Effect.gen(function* () {
  const runtime = yield* BrowserRuntime;
  yield* prepareWorld(runtime, defaultWorld);

  const ready = yield* serveWorld(runtime, defaultWorld, {
    api: port("FIDY_APP_API_PORT", defaultApiPort),
    fixtures: port("FIDY_APP_FIXTURE_PORT", defaultFixturePort),
  });

  process.stdout.write(ready + "\n");

  return yield* Effect.never;
});

if (import.meta.main) {
  BunRuntime.runMain(
    loopback.pipe(
      Effect.scoped,
      Effect.provide(
        Layer.merge(
          BrowserRuntime.layer.pipe(Layer.provideMerge(BunFileSystem.layer)),
          SecureRandom.layerWebCrypto
        )
      )
    )
  );
}
