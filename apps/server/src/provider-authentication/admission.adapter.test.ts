import publicWorker from "~/workers/public-worker";
import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Array as Arr, Clock, Effect, Schema } from "effect";
import type { Miniflare, Response } from "miniflare";
import { expect } from "vitest";
import { native, nativeBrowserPlatform } from "~/test-support/user-store.test-fixture";
import { browser } from "~/test-support/browser-bootstrap.test-fixture";
import { webSignupDisclosure } from "~/consent/operations";

const drain = (response: Pick<Response, "arrayBuffer">): Effect.Effect<ArrayBuffer> =>
  native(() => response.arrayBuffer());

const pollStatus =
  (
    runtime: Miniflare,
    context: ReturnType<typeof browser>,
    payload: string
  ): ((index: number) => Effect.Effect<Response>) =>
  (index) =>
    native(() =>
      runtime.dispatchFetch(context.api + "/web/providers/google/status", {
        method: "POST",
        headers: { ...context.headers, "CF-Connecting-IP": "192.0.2." + index },
        body: payload,
      })
    ).pipe(Effect.tap(drain));

const loginUnavailable = {
  code: "rate_limited",
  message: "El inicio de sesión no está disponible temporalmente. Intenta de nuevo más tarde.",
};

const patUnavailable = {
  code: "rate_limited",
  message: "PAT pairing is temporarily unavailable. Try again later.",
};

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  test.effect(
    "applies shared source and expensive-request limits before provider work and ignores client-supplied source keys",
    () =>
      Effect.gen(function* () {
        const runtime = yield* (yield* nativeBrowserPlatform)();
        const context = browser(runtime);
        const proof = yield* context.pair;

        const directory = yield* native(() =>
          runtime.unsafeGetDurableObjectStorage("core", "Directory", { name: "directory-v1" })
        );

        const deadline = (yield* Clock.currentTimeMillis) + 60000;

        const send = (): ReturnType<typeof context.post> =>
          native(() =>
            runtime.dispatchFetch(context.api + "/web/providers/disclosure", {
              headers: { ...context.headers, "x-provider-source": "f".repeat(64) },
            })
          );

        const first = yield* send();
        expect(first.status).toBe(200);
        yield* native(() => first.arrayBuffer());
        yield* native(() =>
          directory.exec(
            "WITH RECURSIVE sequence(n) AS(VALUES(1) UNION ALL SELECT n+1 FROM sequence WHERE n<118) INSERT INTO bootstrap_admissions(scope,expires_at_ms) SELECT (SELECT scope FROM bootstrap_admissions WHERE scope LIKE 'source:%' LIMIT 1),? FROM sequence",
            deadline
          )
        );
        const limited = yield* send();
        expect(limited.status).toBe(429);
        yield* native(() => limited.arrayBuffer());
        yield* native(() => directory.exec("DELETE FROM bootstrap_admissions"));
        yield* native(() =>
          directory.exec(
            "WITH RECURSIVE sequence(n) AS(VALUES(1) UNION ALL SELECT n+1 FROM sequence WHERE n<300) INSERT INTO bootstrap_admissions(scope,expires_at_ms) SELECT 'exchanges',? FROM sequence",
            deadline
          )
        );

        const expensive = yield* context.post("/web/providers/google/start", {
          ...proof,
          intent: "signup",
          consentRevision: webSignupDisclosure().revision,
        });

        expect(expensive.status).toBe(429);
        yield* native(() => expensive.arrayBuffer());
        expect(
          yield* native(() => directory.exec("SELECT count(*) AS n FROM provider_attempts"))
        ).toEqual([{ n: 0 }]);
      })
  );
  test.effect.each([
    { path: "/web/pairings", start: loginUnavailable },
    { path: "/app/pairings", start: loginUnavailable },
    { path: "/pat-pairings", start: patUnavailable },
    { path: "/web/pairings/redeem", start: null },
    { path: "/app/pairings/redeem", start: null },
    { path: "/pat-pairings/claim", start: null },
    { path: "/web/providers/google/status", start: null },
    { path: "/web/providers/google/complete", start: null },
    { path: "/app/providers/google/status", start: null },
    { path: "/app/providers/google/complete", start: null },
  ])("refuses $path in its published form until the first slot reopens", ({ path, start }) =>
    Effect.gen(function* () {
      const runtime = yield* (yield* nativeBrowserPlatform)();
      const context = browser(runtime);
      yield* context.pair;

      const directory = yield* native(() =>
        runtime.unsafeGetDurableObjectStorage("core", "Directory", { name: "directory-v1" })
      );

      const now = yield* Clock.currentTimeMillis;
      yield* native(() => directory.exec("DELETE FROM bootstrap_admissions"));
      yield* native(() =>
        directory.exec(
          "WITH RECURSIVE seq(n) AS(VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<1200) INSERT INTO bootstrap_admissions(scope,expires_at_ms) SELECT 'global',CASE n WHEN 600 THEN ? ELSE ? END FROM seq",
          now + 40_000,
          now + 60_000
        )
      );

      const limited = yield* native(() =>
        runtime.dispatchFetch(context.api + path, {
          method: "POST",
          headers: path.startsWith("/web/")
            ? context.headers
            : { "content-type": "application/json", "CF-Connecting-IP": "192.0.2.1" },
          body: "{}",
        })
      );

      const retryAfterSeconds = Number(limited.headers.get("retry-after"));

      expect(limited.status).toBe(429);
      expect(yield* native(() => limited.json())).toEqual({
        error: start ?? { code: "rate_limited", retryAfterSeconds },
      });
      expect(Number.isInteger(retryAfterSeconds)).toBe(true);
      expect(retryAfterSeconds).toBeGreaterThan(0);
      expect(retryAfterSeconds).toBeLessThanOrEqual(40);
    })
  );
  test.effect(
    "atomically admits only the remaining global slot, sweeps expired windows, and reports unavailable admission storage",
    () =>
      Effect.gen(function* () {
        const runtime = yield* (yield* nativeBrowserPlatform)();
        const context = browser(runtime);
        yield* context.pair;

        const directory = yield* native(() =>
          runtime.unsafeGetDurableObjectStorage("core", "Directory", { name: "directory-v1" })
        );

        yield* native(() => directory.exec("DELETE FROM bootstrap_admissions"));
        const deadline = (yield* Clock.currentTimeMillis) + 60000;
        yield* native(() =>
          directory.exec(
            "WITH RECURSIVE seq(n) AS(VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<1199) INSERT INTO bootstrap_admissions(scope,expires_at_ms) SELECT 'global',? FROM seq",
            deadline
          )
        );
        yield* native(() =>
          directory.exec(
            "INSERT INTO bootstrap_admissions(scope,expires_at_ms) VALUES('expired',0)"
          )
        );

        const send = (source: string): ReturnType<typeof context.post> =>
          native(() =>
            runtime.dispatchFetch(context.api + "/web/providers/disclosure", {
              headers: { ...context.headers, "CF-Connecting-IP": source },
            })
          );

        const results = yield* Effect.all([send("192.0.2.3"), send("192.0.2.4")], {
          concurrency: 2,
        });

        expect(
          results.map((response) => response.status).sort((left, right) => left - right)
        ).toEqual([200, 429]);

        yield* Effect.forEach(results, drain, { discard: true });
        expect(
          yield* native(() =>
            directory.exec("SELECT count(*) AS n FROM bootstrap_admissions WHERE scope='expired'")
          )
        ).toEqual([{ n: 0 }]);
        yield* native(() =>
          directory.exec("ALTER TABLE bootstrap_admissions RENAME TO offline_admission")
        );
        const offline = yield* send("192.0.2.5");
        expect(offline.status).toBe(503);
        yield* native(() => offline.arrayBuffer());
      })
  );
  test.effect(
    "shares five polls per private verifier across sources and refuses missing source evidence",
    () =>
      Effect.gen(function* () {
        const runtime = yield* (yield* nativeBrowserPlatform)();
        const context = browser(runtime);
        const proof = yield* context.pair;
        const payload = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(proof);

        const polls = yield* Effect.forEach(Arr.range(0, 5), pollStatus(runtime, context, payload));

        expect(polls.map(({ status }) => status)).toEqual([400, 400, 400, 400, 400, 429]);
        expect(Number(polls[5]?.headers.get("retry-after"))).toBeLessThanOrEqual(5);

        const headers = new Headers(context.headers);
        headers.set("CF-Connecting-IP", "");
        headers.set("x-provider-source", "f".repeat(64));

        const missing = yield* native(() =>
          publicWorker.fetch(
            new Request(context.api + "/web/providers/google/status", {
              method: "POST",
              headers,
              body: payload,
            }),
            {
              RELEASE_GIT_SHA: "f".repeat(40),
              CORE: { fetch: () => Promise.reject(new Error("No trusted source may reach Core")) },
              BROWSER_ORIGIN: context.headers.origin ?? "",
              LOCAL_CANONICAL_READ_BEARER: "",
              PAT_ADMISSION_KEY: "key-long-enough-for-this-workerd-fixture",
            }
          )
        );

        expect(missing.status).toBe(503);
        yield* native(() => missing.arrayBuffer());
      })
  );
});
