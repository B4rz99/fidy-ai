import { ownerCheckUrl } from "~/maintenance/maintenance-contract";
import { newId } from "~/secret-material/secret-material";
import { Clock, Effect, Exit, Scope } from "effect";
import { Base64Url } from "effect/encoding";
import { expect } from "vitest";
import type { Miniflare } from "miniflare";
import { browserOrigins, productionTopology } from "~/runtime/runtime-contract";
import {
  type SettledOwner,
  native,
  nativeHostedPlatform,
  nativeUserPlatform,
  userStoreOf,
} from "./user-store.test-fixture";

const bearerLength = 43;

const sessionLifetimeMs = 7776000000;

const freshSessionMs = 600000;

const idleSessionMs = 3600000;

const unauthorizedStatus = 401;

export const alice = {
  user: "10000000-0000-4000-8000-000000000051",
  session: "10000000-0000-4000-8000-000000000061",
  bearer: "1".repeat(bearerLength),
};

export const bob = {
  user: "10000000-0000-4000-8000-000000000052",
  session: "10000000-0000-4000-8000-000000000062",
  bearer: "2".repeat(bearerLength),
};

export type NativeSubject = typeof alice;

const bearerBytes = 32;

const freshSubject = (): NativeSubject => ({
  user: newId(),
  session: newId(),
  bearer: Base64Url.encode(crypto.getRandomValues(new Uint8Array(bearerBytes))),
});

export const category = "10000000-0000-4000-8000-000000000016";

export const transaction = "10000000-0000-4000-8000-000000000088";

export const second = "10000000-0000-4000-8000-000000000089";

export const instant = 1_700_000_000_000;

type ServiceResponse = ReturnType<Awaited<ReturnType<Miniflare["getWorker"]>>["fetch"]>;

export const nativeIngress =
  (runtime: Miniflare) =>
  (url: string, init: RequestInit): ServiceResponse => {
    const request = new Request(url, init);

    return Promise.all([
      runtime.getWorker("financial-client"),
      request.body === null ? null : request.text(),
    ]).then(([client, body]) =>
      client.fetch("https://client.invalid/send", {
        method: "POST",
        body: JSON.stringify({
          url: request.url,
          method: request.method,
          headers: Object.fromEntries(request.headers),
          body,
        }),
      })
    );
  };

export const history = Effect.fn(function* (
  runtime: Miniflare,
  subject: typeof alice = alice,
  query: string = ""
) {
  return yield* native(() =>
    nativeIngress(runtime)(`https://${productionTopology.ingress.hostname}/transactions${query}`, {
      headers: {
        origin: browserOrigins.production,
        "Fidy-Session-Binding": subject.session,
        cookie: `__Host-fidy_session=${subject.bearer}`,
      },
    })
  );
});

export const receivedStatus = Effect.fn(function* (call: ReturnType<typeof history>) {
  const response = yield* call;
  yield* native(() => response.arrayBuffer());

  return response.status;
});

export const seed = Effect.fn(function* (
  runtime: Miniflare,
  subject: typeof alice,
  initialTransaction: boolean = true
) {
  const directory = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "Directory", { name: "directory-v1" })
  );

  const local = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "UserStore", { name: subject.user })
  );

  const digest = yield* native(() =>
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(subject.bearer))
  );

  const now = yield* Clock.currentTimeMillis;

  const exec = (
    ...args: Parameters<typeof local.exec>
  ): Effect.Effect<Awaited<ReturnType<typeof local.exec>>> => native(() => local.exec(...args));

  expect(yield* receivedStatus(history(runtime, subject))).toBe(unauthorizedStatus);
  yield* native(() =>
    directory.exec(
      "INSERT INTO session_routes(token_digest,user_id,session_id,reservation_id,hard_expires_at_ms) VALUES (?,?,?,?,?)",
      digest,
      subject.user,
      subject.session,
      "route-" + subject.session,
      now + sessionLifetimeMs
    )
  );
  expect(yield* receivedStatus(history(runtime, subject))).toBe(unauthorizedStatus);
  yield* exec(
    "INSERT INTO users(id,service_market,locale,time_zone,created_at_ms) VALUES (?,'CO','es-CO','America/Bogota',?)",
    subject.user,
    now
  );
  yield* exec(
    "INSERT INTO web_sessions(id,pairing_id,user_id,token_digest,created_at_ms,fresh_until_ms,idle_expires_at_ms,hard_expires_at_ms) VALUES (?,?,?,?,?,?,?,?)",
    subject.session,
    "10000000-0000-4000-8000-000000000071",
    subject.user,
    digest,
    now,
    now + freshSessionMs,
    now + idleSessionMs,
    now + sessionLifetimeMs
  );
  yield* exec("INSERT INTO categories VALUES (?,'Otros',1)", category);

  if (initialTransaction) {
    yield* exec(
      "INSERT INTO transactions(id,user_id,amount,currency,direction,category_id,occurred_at_ms,created_at_ms) VALUES (?,?,'9007199254740993.15','USD','outflow',?,?,?)",
      transaction,
      subject.user,
      category,
      instant,
      instant
    );
  }

  const user: SettledOwner = yield* userStoreOf(runtime)(subject.user);

  return { exec, digest, directory, now, local, user };
});

const nativeWorkCheck = (
  runtime: Miniflare,
  user: string
): Promise<{ status: number; repaired: string }> =>
  runtime
    .getDurableObjectNamespace("USER_STORE", "core")
    .then((namespace) => namespace.getByName(user).fetch(ownerCheckUrl, { method: "POST" }))
    .then((response) => ({
      status: response.status,
      repaired: response.headers.get("fidy-alarm-repaired") ?? "unreported",
    }));

const sendNativeRequest = (runtime: Miniflare, request: Request): Promise<Response> => {
  const headers = new Headers(request.headers);
  headers.set("cf-connecting-ip", "192.0.2.35");

  return (request.body === null ? Promise.resolve({}) : request.text().then((body) => ({ body })))
    .then((body) =>
      runtime.dispatchFetch(request.url, {
        method: request.method,
        headers: { ...Object.fromEntries(headers), connection: "close" },
        ...body,
      })
    )
    .then((response) =>
      response.text().then(
        (text) =>
          new Response(text, {
            status: response.status,
            headers: Object.fromEntries(response.headers),
          })
      )
    );
};

type NativeSubjects = readonly [NativeSubject, NativeSubject];

const journeyOn = Effect.fn(function* (runtime: Miniflare, subjects: NativeSubjects) {
  const [firstSubject, secondSubject] = subjects;
  const first = yield* seed(runtime, firstSubject, false);
  const other = yield* seed(runtime, secondSubject, false);
  yield* first.exec(
    "INSERT INTO categories VALUES (?,'Mercado',2)",
    "10000000-0000-4000-8000-000000000012"
  );

  const owner = (id: string): typeof first.local => {
    if (id === firstSubject.user) return first.local;

    if (id === secondSubject.user) return other.local;
    throw new Error("Unknown test User");
  };

  const exec = (
    ...args: Parameters<typeof first.local.exec>
  ): ReturnType<typeof first.local.exec> => first.local.exec(...args);

  const send = (request: Request): Promise<Response> => sendNativeRequest(runtime, request);

  const browser = (index: number, path = "/transactions"): Promise<Response> => {
    const subject = index === 0 ? firstSubject : secondSubject;

    return send(
      new Request(`https://${productionTopology.ingress.hostname}${path}`, {
        headers: {
          origin: browserOrigins.production,
          "Fidy-Session-Binding": subject.session,
          cookie: `__Host-fidy_session=${subject.bearer}`,
        },
      })
    );
  };

  return {
    runtime,
    subjects,
    owner,
    exec,
    send,
    browser,
    directory: first.directory,
    checkWork: (user: string): ReturnType<typeof nativeWorkCheck> => nativeWorkCheck(runtime, user),
    refillRequestBurst: (user: string): Promise<void> =>
      owner(user)
        .exec("DELETE FROM canonical_request_buckets")
        .then(() => undefined),
  };
});

export const makeNativeTransactionJourney = Effect.fn(function* (
  ceiling?: string,
  platform: typeof nativeUserPlatform = nativeUserPlatform
) {
  const create = yield* platform;
  const runtime = yield* create(ceiling);

  return yield* journeyOn(runtime, [alice, bob]);
});

export const nativeTransactionJourney = makeNativeTransactionJourney();

const shared = {
  scope: Scope.makeUnsafe(),
  runtimes: new Map<typeof nativeUserPlatform, Map<string, Miniflare>>(),
};

const defaultCeiling = "1000000000";

const sharedRuntime = Effect.fn(function* (platform: typeof nativeUserPlatform, ceiling: string) {
  const byCeiling = shared.runtimes.get(platform) ?? new Map<string, Miniflare>();
  shared.runtimes.set(platform, byCeiling);
  const existing = byCeiling.get(ceiling);

  if (existing !== undefined) return existing;

  const runtime = yield* platform.pipe(
    Effect.flatMap((create) => create(ceiling)),
    Scope.provide(shared.scope)
  );

  byCeiling.set(ceiling, runtime);

  return runtime;
});

export const closeSharedNativeRuntimes = (): Promise<void> => {
  const { scope } = shared;
  shared.scope = Scope.makeUnsafe();
  shared.runtimes = new Map();

  return Effect.runPromise(Scope.close(scope, Exit.void));
};

export const makeSharedNativeTransactionJourney = Effect.fn(function* (
  platform: typeof nativeUserPlatform = nativeUserPlatform,
  ceiling: string = defaultCeiling
) {
  const runtime = yield* sharedRuntime(platform, ceiling);

  return yield* journeyOn(runtime, [freshSubject(), freshSubject()]);
});

export const sharedNativeTransactionJourney = makeSharedNativeTransactionJourney();

export const nativeHostedTransactionJourney = makeNativeTransactionJourney(
  undefined,
  nativeHostedPlatform
);

const patPrefixLength = 4;

const shortIdLength = 8;

const patLifetime = 604800000;

export const seedNativePAT = Effect.fn(function* ({
  db,
  userId,
  token,
  scopes,
  current,
}: Readonly<{
  db: Effect.Success<typeof nativeTransactionJourney>;
  userId: string;
  token: string;
  scopes: ReadonlyArray<string>;
  current: number;
}>) {
  const id = newId();
  const shortId = token.slice(patPrefixLength, patPrefixLength + shortIdLength);

  const digestBytes = yield* native(() =>
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))
  );

  yield* native(() =>
    db
      .owner(userId)
      .exec(
        "INSERT INTO pats(id,user_id,short_id,bearer_digest,recipient_label,scopes_json,lifetime_days,created_at_ms,issued_at_ms,expires_at_ms,request_id) VALUES(?,?,?,?,'agent',?,7,?,?,?,?)",
        id,
        userId,
        shortId,
        digestBytes,
        JSON.stringify(scopes),
        current,
        current,
        current + patLifetime,
        id
      )
  );
  yield* native(() =>
    db.directory.exec(
      "INSERT OR REPLACE INTO pat_routes VALUES (?,?,?,?,?)",
      shortId,
      userId,
      id,
      "route-" + id,
      current + patLifetime
    )
  );
});

export const nativeBrowserWrite =
  (db: Pick<Effect.Success<typeof nativeTransactionJourney>, "send">) =>
  (
    user: typeof alice,
    input: { path: string; method: string } & ({} | { body: unknown })
  ): Effect.Effect<Response> => {
    const init = {
      method: input.method,
      headers: {
        origin: browserOrigins.production,
        cookie: "__Host-fidy_session=" + user.bearer,
        "Fidy-Session-Binding": user.session,
        "content-type": "application/json",
      },
    };

    return native(() =>
      db.send(
        new Request(
          "https://api.fidyapp.com" + input.path,
          "body" in input ? { ...init, body: JSON.stringify(input.body) } : init
        )
      )
    );
  };
