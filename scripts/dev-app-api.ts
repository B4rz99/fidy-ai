import { BunFileSystem, BunRuntime } from "@effect/platform-bun";
import { Effect, Layer, Option, Schema } from "effect";
import type { Miniflare } from "miniflare";
import {
  appFixtureNames,
  appFixtureUsers,
  approvePairingAs,
  fixtureLedgers,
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
  const { publicCode, as } = approval.value;
  const response = yield* approvePairingAs(runtime, appFixtureUsers[as].caller, publicCode);

  return new Response(null, { status: response.ok ? noContent : response.status });
});

const seed = Effect.fn(function* (runtime: Miniflare, body: unknown) {
  const request = Schema.decodeUnknownOption(SeedRequest)(body);

  if (Option.isNone(request)) return new Response(null, { status: 400 });
  const { as, ledger } = request.value;
  yield* seedFixtureLedger(runtime, appFixtureUsers[as], ledger);

  return new Response(null, { status: noContent });
});

const fixtureRoutes = { "/approve": approve, "/seed": seed } as const;

export const fixture = Effect.fn(function* (runtime: Miniflare, request: Request) {
  const route = Option.fromNullishOr(
    Object.entries(fixtureRoutes).find(([path]) => path === new URL(request.url).pathname)
  );

  if (request.method !== "POST" || request.headers.has("origin") || Option.isNone(route)) {
    return new Response(null, { status: 403 });
  }

  const [, handle] = route.value;

  return yield* handle(runtime, yield* native(() => request.json()));
});

const loopback = Effect.gen(function* () {
  const runtime = yield* BrowserRuntime;

  yield* Effect.forEach(
    Object.values(appFixtureUsers),
    (user) => prepareFixtureUser(runtime, user),
    {
      discard: true,
    }
  );
  const run = Effect.runPromiseWith(yield* Effect.context<never>());

  const api = Bun.serve({
    hostname: "127.0.0.1",
    port: port("FIDY_APP_API_PORT", defaultApiPort),
    fetch: (request) => run(forward(runtime, request)),
  });

  const fixtures = Bun.serve({
    hostname: "127.0.0.1",
    port: port("FIDY_APP_FIXTURE_PORT", defaultFixturePort),
    fetch: (request) => run(fixture(runtime, request)),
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
