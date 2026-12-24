import {
  approvePairingAs,
  prepareFixtureUser,
} from "../apps/server/src/web-session/app-login.test-fixture";
import { BunFileSystem, BunRuntime } from "@effect/platform-bun";
import { Context, Effect, Layer, Schema } from "effect";
import type { Miniflare } from "miniflare";
import { browserOrigins } from "../apps/server/src/runtime/runtime-contract";
import { BrowserLoginPublicCode } from "../apps/server/src/browser-login/model.pure";
import {
  native,
  nativeBrowserPlatform,
} from "../apps/server/src/test-support/user-store.test-fixture";

const noContent = 204;

const caller = "CO.Recurring";

const recurringUser = "24000000-0000-4000-8000-000000000401";

const origin = "https://127.0.0.1:4174";

const operator = "http://127.0.0.1:4175";

export const prepareBrowserUser = Effect.fn(function* (runtime: Miniflare, subject: string) {
  return yield* prepareFixtureUser(runtime, { userId: subject, caller });
});

export const approve = Effect.fn(function* (runtime: Miniflare, request: Request) {
  const url = new URL(request.url),
    code = url.searchParams.get("code") ?? "";

  if (
    url.origin !== operator ||
    request.headers.has("origin") ||
    request.method !== "POST" ||
    url.pathname !== "/approve" ||
    !Schema.is(BrowserLoginPublicCode)(code)
  ) {
    return new Response(null, { status: 403 });
  }

  const response = yield* approvePairingAs(runtime, caller, code);

  return new Response(null, { status: response.ok ? noContent : response.status });
});

export const forward = Effect.fn(function* (
  runtime: Miniflare,
  request: Request,
  onIngress?: () => void
) {
  const url = new URL(request.url);

  if (url.origin !== origin) return new Response(null, { status: 403 });
  const headers = new Headers(request.headers);
  headers.set("cf-connecting-ip", "127.0.0.1");
  const body = request.body === null ? undefined : yield* native(() => request.arrayBuffer());

  const init = {
    method: request.method,
    headers: Object.fromEntries(headers),
    body,
    redirect: "manual" as const,
    signal: request.signal,
  };

  const response = yield* native(() => {
    onIngress?.();

    return runtime.dispatchFetch(url.href, init);
  });

  return new Response(response.body, { status: response.status, headers: response.headers });
});

export class BrowserRuntime extends Context.Service<BrowserRuntime, Miniflare>()(
  "fidy-ai/scripts/dev-browser-api/BrowserRuntime"
) {
  static readonly make = Effect.gen(function* () {
    const create = yield* nativeBrowserPlatform;
    const revision = Bun.spawnSync(["git", "rev-parse", "HEAD"]);

    const digest = Bun.spawnSync([
      process.execPath,
      "run",
      "--silent",
      "--cwd",
      "apps/server",
      "contracts:digest",
    ]);

    if (revision.exitCode !== 0 || digest.exitCode !== 0) {
      return yield* Effect.die("Could not resolve local release identity");
    }

    return yield* create(undefined, [], {
      BROWSER_ORIGIN: browserOrigins.acceptance,
      GOOGLE_REDIRECT_URI: `${origin}/providers/google/callback`,
      MICROSOFT_REDIRECT_URI: `${origin}/providers/microsoft/callback`,
      APPLE_REDIRECT_URI: `${origin}/providers/apple/callback`,
      RELEASE_GIT_SHA: revision.stdout.toString().trim(),
      CONTRACT_DIGEST: digest.stdout.toString().trim(),
    });
  });

  static readonly layer = Layer.effect(this, this.make);
}

const loopback = Effect.gen(function* () {
  const runtime = yield* BrowserRuntime;
  yield* prepareBrowserUser(runtime, recurringUser);
  const run = Effect.runPromiseWith(yield* Effect.context<never>());

  const api = Bun.serve({
    hostname: "127.0.0.1",
    port: 4174,
    tls: {
      cert: Bun.file(Bun.env.PLAYWRIGHT_TLS_CERT ?? ""),
      key: Bun.file(Bun.env.PLAYWRIGHT_TLS_KEY ?? ""),
    },
    fetch: (req) => run(forward(runtime, req)),
  });

  const approvals = Bun.serve({
    hostname: "127.0.0.1",
    port: 4175,
    fetch: (req) => run(approve(runtime, req)),
  });

  yield* Effect.addFinalizer(() =>
    native(() => Promise.all([approvals.stop(true), api.stop(true)]))
  );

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
