import { ownNativeResponse } from "@fidy/server/native-http";

import {
  Array as Arr,
  Cause,
  Context,
  Data,
  DateTime,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Function,
  Layer,
  Match,
  Option,
  Predicate,
  Redacted,
  Result,
  Schema,
} from "effect";
import { TestClock } from "effect/testing";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  type HttpClientRequest as HttpClientRequestType,
  HttpClientResponse,
  UrlParams,
} from "effect/http";
import { AsyncResult, AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vitest";
import { type BrowserHttpBoundary, browserHttpClientLayer } from "@/transport/browser-http-policy";
import {
  type CanonicalQueryFailure,
  type CanonicalQueryState,
  presentCanonicalQuery,
} from "@/transport/canonical-query";
import {
  ManualPATRequestId,
  PATRecipientLabel,
  makeFidyClient,
  makeSubscriptionEnrollmentClient,
  makeWebAuthClient,
} from "@/transport/client";
import { type IssuedPAT, SubmitForExtractionInput } from "@fidy/server/client";
import {
  HostedTurnProgressRequest,
  HostedTurnRequest,
  makeHostedTurnClient,
} from "@/transport/hosted-turn-client";

const responseJson = (
  request: HttpClientRequestType.HttpClientRequest,
  body: unknown,
  status = 200
): HttpClientResponse.HttpClientResponse =>
  HttpClientResponse.fromWeb(
    request,
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    })
  );

const makeHttpClient = (
  handler: (
    request: HttpClientRequestType.HttpClientRequest
  ) => Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError>
): HttpClient.HttpClient =>
  HttpClient.makeWith<
    HttpClientError.HttpClientError,
    never,
    HttpClientError.HttpClientError,
    never
  >((effect) => Effect.flatMap(effect, handler), Effect.succeed);

type CanonicalPhase<A, E> = Readonly<{
  phase: CanonicalQueryState<A, E>["_tag"];
  waiting: boolean;
}>;

const canonicalPhase = <A, E>(result: AsyncResult.AsyncResult<A, E>): CanonicalPhase<A, E> => {
  const state = presentCanonicalQuery(result);

  return { phase: state._tag, waiting: state.waiting };
};

const canonicalFailurePhase = <A, E>(
  result: AsyncResult.AsyncResult<A, E>
): Option.Option<CanonicalQueryFailure<E>["_tag"]> =>
  result.pipe(
    presentCanonicalQuery,
    Match.value,
    Match.tagsExhaustive({
      Initial: () => Option.none(),
      Ready: (state) => Option.map(state.refreshFailure, (failure) => failure._tag),
      Failure: (state) => Option.some(state.failure._tag),
    })
  );

const canonicalReadyValue = <A, E>(result: AsyncResult.AsyncResult<A, E>): Option.Option<A> =>
  result.pipe(
    presentCanonicalQuery,
    Match.value,
    Match.tag("Ready", (state) => Option.some(state.value)),
    Match.orElse(() => Option.none())
  );

class NativeLifetimeTestFailed extends Data.TaggedError("NativeLifetimeTestFailed")<{
  readonly cause: unknown;
}> {}

const fetchResolving = (response: Response): typeof globalThis.fetch =>
  Object.assign(() => Promise.resolve(response), globalThis.fetch);

const requestBodyOf = (
  request: HttpClientRequestType.HttpClientRequest
): HttpClientRequestType.HttpClientRequest["body"] => request.body;

const requestBodyText = (request: HttpClientRequestType.HttpClientRequest): string =>
  Predicate.isTagged(request.body, "Uint8Array") ? new TextDecoder().decode(request.body.body) : "";

const queuedStatementSubmissionBody = {
  data: {
    id: "f1d1a000-0000-4000-8000-000000000401",
    parserRevision: "statement-parser-v1",
    sourceFormat: "csv",
    status: "queued",
    submittedAt: "2026-09-24T00:00:00.000Z",
  },
  next: [],
};

const SentStatementSubmission = Schema.Struct({
  idempotencyKey: Schema.String,
  reference: Schema.Struct({
    byteLength: Schema.Int,
    sha256: Schema.String,
    stagingId: Schema.String,
  }),
});

const interruptibleWork = (
  onStarted: () => void,
  onInterrupted: () => void
): Effect.Effect<never> =>
  Effect.callback<never>(() => {
    onStarted();

    return Effect.sync(onInterrupted);
  });

const policyTestOrigin = "https://api.test.fidyapp.com";

const makePolicyTestClient = (
  httpClient: Layer.Layer<HttpClient.HttpClient>,
  boundary: BrowserHttpBoundary = "canonical"
): Effect.Effect<HttpClient.HttpClient> =>
  Layer.build(httpClient.pipe(browserHttpClientLayer(boundary, policyTestOrigin))).pipe(
    Effect.map((context) => Context.get(context, HttpClient.HttpClient)),
    Effect.scoped
  );

const boundaryExitKind = (
  exit: Exit.Exit<unknown, unknown>
): "http-defect" | "interrupted" | "schema-defect" | "typed-failure" => {
  if (Exit.isSuccess(exit)) throw new Error("Expected a boundary failure");

  if (Cause.hasInterrupts(exit.cause)) return "interrupted";
  const defect = Cause.findDefect(exit.cause);

  if (Result.isFailure(defect)) return "typed-failure";

  if (HttpClientError.isHttpClientError(defect.success)) return "http-defect";

  if (Schema.isSchemaError(defect.success)) return "schema-defect";
  throw new Error("Expected an HTTP or Schema boundary defect");
};

type PATDisclosureBody = Readonly<{
  data: typeof IssuedPAT.Encoded;
  next: ReadonlyArray<never>;
}>;

class PATWireBody extends Data.TaggedClass("PAT")<
  Omit<(typeof IssuedPAT.Encoded)["pat"], "_tag"> & Readonly<{ idleExpiresAt: string }>
> {}

const manualPATDisclosureBody = (bearer: string): PATDisclosureBody => ({
  data: {
    pat: new PATWireBody({
      id: "f1d1a000-0000-4000-8000-000000000248",
      shortId: "created1",
      recipientLabel: "Automatización casa",
      scopes: ["read", "dashboard"],
      lifetimeDays: 90,
      lastUsedAt: null,
      revokedAt: null,
      createdAt: "2026-08-10T12:00:00Z",
      expiresAt: "2026-11-08T12:00:00Z",
      idleExpiresAt: "2026-11-08T12:00:00Z",
    }),
    bearer,
  },
  next: [],
});

describe("subscription enrollment transport", () => {
  it.effect("interrupts in-flight work and refuses access as soon as its runtime is disposed", () =>
    Effect.gen(function* () {
      const started = Deferred.makeUnsafe<void>();
      const context = yield* Effect.context<never>();
      let interrupted = 0;

      const client = makeSubscriptionEnrollmentClient({
        apiOrigin: "https://api.test.fidyapp.com",
      });

      const onStarted = (): void => {
        Deferred.succeed(started, undefined).pipe(Effect.runSyncWith(context));
      };

      const onInterrupted = (): void => {
        interrupted += 1;
      };

      const request = client.execute(() => interruptibleWork(onStarted, onInterrupted));

      yield* Deferred.await(started);
      const disposal = client.dispose();

      yield* Effect.tryPromise(() => expect(request).rejects.toBeDefined());
      yield* Effect.tryPromise(() => disposal);
      expect(interrupted).toBe(1);
      const staleWork = (): Effect.Effect<string> => Effect.succeed("stale");
      yield* Effect.tryPromise(() => expect(client.execute(staleWork)).rejects.toBeDefined());
    })
  );
});

const unreplayedRefusals = [
  { boundary: "canonical", status: 503, code: "unavailable", retry: "1" },
  { boundary: "canonical", status: 429, code: "quota_exhausted", retry: "1" },
  { boundary: "canonical", status: 429, code: "rate_limited", retry: "invalid" },
  { boundary: "canonical", status: 429, code: "rate_limited", retry: "3600" },
  { boundary: "web-auth", status: 429, code: "rate_limited", retry: "1" },
  { boundary: "enrollment", status: 429, code: "rate_limited", retry: "1" },
] as const;

describe("browser HTTP policy", () => {
  it.effect("bounds a burst of canonical transfers before the server has to refuse them", () =>
    Effect.gen(function* () {
      let active = 0;
      let peak = 0;
      let attempts = 0;

      const acquire = Effect.sync(() => {
        active++;
        attempts++;
        peak = Math.max(peak, active);
      });

      const release = Effect.sync(() => {
        active--;
      });

      const respond = Effect.fn(function* (request: HttpClientRequest.HttpClientRequest) {
        return yield* Effect.acquireUseRelease(
          acquire,
          Function.constant(Effect.sleep("1 second").pipe(Effect.as(responseJson(request, {})))),
          Function.constant(release)
        );
      });

      const client = yield* makeHttpClient(respond).pipe(
        Layer.succeed(HttpClient.HttpClient),
        makePolicyTestClient
      );

      const burst = yield* Effect.forEach(
        Array.from({ length: 8 }),
        () => client.get(`${policyTestOrigin}/categories`),
        { concurrency: "unbounded" }
      ).pipe(Effect.forkChild);

      yield* TestClock.adjust("500 millis");
      expect(peak).toBe(2);
      yield* TestClock.adjust("4 seconds");
      expect(yield* Fiber.join(burst)).toHaveLength(8);
      expect(attempts).toBe(8);
      expect(active).toBe(0);
    })
  );

  it.effect("interrupts queued transfers without dispatching them or losing a permit", () =>
    Effect.gen(function* () {
      const hold = yield* Deferred.make<void>();
      const ready = yield* Deferred.make<void>();
      let attempts = 0;

      const respond = Effect.fn(function* (request: HttpClientRequest.HttpClientRequest) {
        attempts++;

        if (attempts === 2) yield* Deferred.succeed(ready, undefined);
        yield* Deferred.await(hold);

        return responseJson(request, {});
      });

      const client = yield* makeHttpClient(respond).pipe(
        Layer.succeed(HttpClient.HttpClient),
        makePolicyTestClient
      );

      const first = yield* Effect.forkChild(client.get(`${policyTestOrigin}/categories`));
      const second = yield* Effect.forkChild(client.get(`${policyTestOrigin}/categories`));
      yield* Deferred.await(ready);
      const queued = yield* Effect.forkChild(client.get(`${policyTestOrigin}/transactions`));
      yield* TestClock.adjust("1 millis");
      expect(attempts).toBe(2);
      yield* Fiber.interrupt(queued);
      yield* Deferred.succeed(hold, undefined);
      yield* Fiber.join(first);
      yield* Fiber.join(second);
      yield* client.get(`${policyTestOrigin}/categories`);
      expect(attempts).toBe(3);
    })
  );

  it.effect("interrupts preparation at the original deadline without dispatching", () =>
    Effect.gen(function* () {
      const preparing = Deferred.makeUnsafe<void>();
      let interrupted = false;

      const markInterrupted = (): void => {
        interrupted = true;
      };

      let attempts = 0;

      const base = makeHttpClient((request) => {
        attempts++;

        return Effect.succeed(responseJson(request, {}));
      }).pipe(
        HttpClient.mapRequestEffect((request) =>
          Deferred.succeed(preparing, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.ensuring(Effect.sync(markInterrupted)),
            Effect.as(request)
          )
        )
      );

      const client = yield* base.pipe(Layer.succeed(HttpClient.HttpClient), makePolicyTestClient);

      const work = yield* Effect.forkChild(
        client.get(`${policyTestOrigin}/categories`).pipe(Effect.exit)
      );

      yield* Deferred.await(preparing);
      yield* TestClock.adjust("15 seconds");
      expect(interrupted).toBe(true);
      expect(Exit.isFailure(yield* Fiber.join(work))).toBe(true);
      expect(attempts).toBe(0);
    })
  );

  it.effect.each([
    { boundary: "canonical", path: "/categories", remainingSeconds: 13 },
    { boundary: "web-auth", path: "/web/consent", remainingSeconds: 8 },
    { boundary: "web-auth", path: "/web/connections/begin", remainingSeconds: 33 },
    { boundary: "enrollment", path: "/enroll", remainingSeconds: 18 },
    { boundary: "hosted-turn", path: "/turn", remainingSeconds: 133 },
  ] as const)(
    "uses only the original remaining boundary budget after preparation for $boundary $path",
    ({ boundary, path, remainingSeconds }) =>
      Effect.gen(function* () {
        const preparing = Deferred.makeUnsafe<void>();
        const prepared = Deferred.makeUnsafe<void>();
        const transferring = Deferred.makeUnsafe<void>();
        let interrupted = false;

        const markInterrupted = (): void => {
          interrupted = true;
        };

        const base = makeHttpClient(() =>
          Deferred.succeed(transferring, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.ensuring(Effect.sync(markInterrupted))
          )
        ).pipe(
          HttpClient.mapRequestEffect((request) =>
            Deferred.succeed(preparing, undefined).pipe(
              Effect.andThen(Deferred.await(prepared)),
              Effect.as(request)
            )
          )
        );

        const client = yield* makePolicyTestClient(
          Layer.succeed(HttpClient.HttpClient, base),
          boundary
        );

        const work = yield* Effect.forkChild(
          client.get(`${policyTestOrigin}${path}`).pipe(Effect.exit)
        );

        yield* Deferred.await(preparing);
        yield* TestClock.adjust("2 seconds");
        yield* Deferred.succeed(prepared, undefined);
        yield* Deferred.await(transferring);
        yield* TestClock.adjust(`${remainingSeconds - 1} seconds`);
        expect(interrupted).toBe(false);
        yield* TestClock.adjust("1 second");
        expect(interrupted).toBe(true);
        expect(Exit.isFailure(yield* Fiber.join(work))).toBe(true);
      })
  );

  it.effect("counts transfer queue time inside the original canonical deadline", () =>
    Effect.gen(function* () {
      let attempts = 0;

      const stalled = Effect.suspend(() => {
        attempts++;

        return Effect.never;
      });

      const client = yield* makeHttpClient(() => stalled).pipe(
        Layer.succeed(HttpClient.HttpClient),
        makePolicyTestClient
      );

      const burst = yield* Effect.forEach(
        Array.from({ length: 3 }),
        () => client.get(`${policyTestOrigin}/categories`).pipe(Effect.exit),
        { concurrency: "unbounded" }
      ).pipe(Effect.forkChild);

      yield* TestClock.adjust("15 seconds");
      const results = yield* Fiber.join(burst);
      expect(results.every(Exit.isFailure)).toBe(true);
      expect(attempts).toBe(2);
    })
  );

  it.effect("holds transfer capacity until response bodies are materialized", () =>
    Effect.gen(function* () {
      const bodies: ReadableStream<Uint8Array>[] = [];
      const controllers: ReadableStreamDefaultController<Uint8Array>[] = [];

      for (let index = 0; index < 8; index++) {
        bodies.push(
          new ReadableStream({
            start(controller): void {
              controllers.push(controller);
            },
          })
        );
      }

      let attempts = 0;

      const respond = (
        request: HttpClientRequest.HttpClientRequest
      ): Effect.Effect<HttpClientResponse.HttpClientResponse> =>
        Effect.succeed(HttpClientResponse.fromWeb(request, new Response(bodies[attempts++])));

      const client = yield* makeHttpClient(respond).pipe(
        Layer.succeed(HttpClient.HttpClient),
        makePolicyTestClient
      );

      const burst = yield* Effect.forEach(
        Array.from({ length: 8 }),
        () => client.get(`${policyTestOrigin}/categories`),
        { concurrency: "unbounded" }
      ).pipe(Effect.forkChild);

      yield* Effect.forEach(
        Arr.range(0, 3),
        Effect.fnUntraced(function* (wave) {
          yield* TestClock.adjust("1 millis");
          expect(attempts).toBe((wave + 1) * 2);

          for (const controller of controllers.slice(wave * 2, wave * 2 + 2)) {
            controller.enqueue(new TextEncoder().encode("{}"));
            controller.close();
          }
        }),
        { discard: true }
      );

      expect(yield* Fiber.join(burst)).toHaveLength(8);
    })
  );

  it.effect("leaves capacity available while refused requests wait to retry", () =>
    Effect.gen(function* () {
      let attempts = 0;

      const respond = (
        request: HttpClientRequest.HttpClientRequest
      ): Effect.Effect<HttpClientResponse.HttpClientResponse> => {
        attempts++;

        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            request.url.endsWith("/refused")
              ? Response.json(
                  { error: { code: "rate_limited", message: "Retry later." }, next: [] },
                  { status: 429, headers: { "retry-after": "5" } }
                )
              : Response.json({})
          )
        );
      };

      const client = yield* makeHttpClient(respond).pipe(
        Layer.succeed(HttpClient.HttpClient),
        makePolicyTestClient
      );

      const first = yield* Effect.forkChild(client.get(`${policyTestOrigin}/refused`));
      const second = yield* Effect.forkChild(client.get(`${policyTestOrigin}/refused`));
      yield* TestClock.adjust("1 millis");
      expect(attempts).toBe(2);
      const third = yield* Effect.forkChild(client.get(`${policyTestOrigin}/categories`));
      yield* TestClock.adjust("1 millis");
      expect(attempts).toBe(3);
      expect((yield* Fiber.join(third)).status).toBe(200);
      yield* Fiber.interrupt(first);
      yield* Fiber.interrupt(second);
    })
  );

  it.effect.each([
    ["POST", "canonical", "/dashboard/initialize"],
    ["POST", "web-auth", "/web/connections/begin"],
    ["GET", "web-auth", "/web/consent"],
  ] as const)(
    "retries eligible operations only after a declared unadmitted resource refusal for %s %s %s",
    ([method, boundary, path]) =>
      Effect.gen(function* () {
        const started = Deferred.makeUnsafe<void>();
        let attempts = 0;

        const respond = Effect.fn(function* (request: HttpClientRequest.HttpClientRequest) {
          attempts++;
          yield* Deferred.succeed(started, undefined);

          return HttpClientResponse.fromWeb(
            request,
            Response.json(
              attempts === 1
                ? { error: { code: "rate_limited", message: "Retry later." }, next: [] }
                : { data: "accepted", next: [] },
              { status: attempts === 1 ? 429 : 200, headers: { "retry-after": "1" } }
            )
          );
        });

        const base = makeHttpClient(respond);

        const client = yield* makePolicyTestClient(
          Layer.succeed(HttpClient.HttpClient, base),
          boundary
        );

        const work = yield* Effect.forkChild(
          client.execute(HttpClientRequest.make(method)(`${policyTestOrigin}${path}`))
        );

        yield* Deferred.await(started);
        yield* TestClock.adjust("1 second");
        const result = yield* Fiber.join(work);
        expect(result.status).toBe(200);
        expect(yield* result.json).toEqual({ data: "accepted", next: [] });
        expect(attempts).toBe(2);
      })
  );

  it.effect(
    "nests one safe-read transport retry in each resource round and preserves the final body",
    () =>
      Effect.gen(function* () {
        let attempts = 0;
        const started = Deferred.makeUnsafe<void>();
        const body = { error: { code: "rate_limited", message: "Retry later." }, next: [] };

        const respond = Effect.fn(function* (request: HttpClientRequest.HttpClientRequest) {
          attempts++;
          yield* Deferred.succeed(started, undefined);

          if (attempts % 2 === 1) {
            return yield* new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({ request }),
            });
          }

          return HttpClientResponse.fromWeb(
            request,
            Response.json(body, { status: 429, headers: { "retry-after": "1" } })
          );
        });

        const base = makeHttpClient(respond);
        const client = yield* base.pipe(Layer.succeed(HttpClient.HttpClient), makePolicyTestClient);
        const work = yield* Effect.forkChild(client.get(`${policyTestOrigin}/dashboard/view`));
        yield* Deferred.await(started);

        yield* Effect.forEach(Arr.range(0, 5), () => TestClock.adjust("1 second"), {
          discard: true,
        });

        const result = yield* Fiber.join(work);
        expect(result.status).toBe(429);
        expect(yield* result.json).toEqual(body);
        expect(attempts).toBe(14);
      })
  );

  it.effect.each([false, true])(
    "keeps resource pacing inside the original deadline and interruption lifetime (interrupted: %s)",
    (interrupted) =>
      Effect.gen(function* () {
        let attempts = 0;
        const started = Deferred.makeUnsafe<void>();

        const respond = Effect.fn(function* (request: HttpClientRequest.HttpClientRequest) {
          attempts++;
          yield* Deferred.succeed(started, undefined);

          return HttpClientResponse.fromWeb(
            request,
            Response.json(
              { error: { code: "rate_limited", message: "Retry later." }, next: [] },
              { status: 429, headers: { "retry-after": "5" } }
            )
          );
        });

        const client = yield* makeHttpClient(respond).pipe(
          Layer.succeed(HttpClient.HttpClient),
          makePolicyTestClient
        );

        const work = yield* Effect.forkChild(
          client.post(`${policyTestOrigin}/dashboard/initialize`)
        );

        yield* Deferred.await(started);

        if (interrupted) yield* Fiber.interrupt(work);
        yield* TestClock.adjust("15 seconds");
        expect(Exit.isFailure(yield* Fiber.await(work))).toBe(true);
        expect(attempts).toBeGreaterThanOrEqual(1);
        expect(attempts).toBeLessThanOrEqual(interrupted ? 1 : 3);
      })
  );

  it.effect.each(unreplayedRefusals)(
    "does not replay uncertain mutations, commercial exhaustion or noncanonical refusals for $boundary $status $code $retry",
    (entry) =>
      Effect.gen(function* () {
        let attempts = 0;
        const body = { error: { code: entry.code, message: "Retry later." }, next: [] };

        const base = makeHttpClient((request) => {
          attempts++;

          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              Response.json(body, {
                status: entry.status,
                headers: { "retry-after": entry.retry },
              })
            )
          );
        });

        const client = yield* makePolicyTestClient(
          Layer.succeed(HttpClient.HttpClient, base),
          entry.boundary
        );

        const result = yield* client.post(`${policyTestOrigin}/work`);
        expect(yield* result.json).toEqual(body);
        expect(attempts).toBe(1);
      })
  );

  it.effect("terminates a request when its browser deadline expires", () =>
    Effect.gen(function* () {
      const neverClient = makeHttpClient(() => Effect.never);

      const client = yield* neverClient.pipe(
        Layer.succeed(HttpClient.HttpClient),
        makePolicyTestClient
      );

      const fiber = yield* Effect.forkChild(client.get("https://api.test.fidyapp.com/health"));

      yield* TestClock.adjust("15 seconds");
      const exit = yield* Fiber.await(fiber);

      expect(exit).toEqual(
        Exit.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({
              request: HttpClientRequest.make("GET")("https://browser-api.invalid"),
              description: "browser request deadline exceeded",
            }),
          })
        )
      );
    })
  );

  it.effect("refuses cross-origin destinations before sending a credentialed request", () =>
    Effect.gen(function* () {
      let executions = 0;

      const httpClient = makeHttpClient((request) => {
        executions++;

        return Effect.succeed(responseJson(request, { ok: true }));
      });

      const client = yield* makePolicyTestClient(
        Layer.succeed(HttpClient.HttpClient, httpClient),
        "web-auth"
      );

      const exit = yield* client.get("https://attacker.example/collect").pipe(Effect.exit);

      expect(executions).toBe(0);
      expect(exit).toEqual(
        Exit.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({
              request: HttpClientRequest.make("GET")("https://browser-api.invalid"),
              description: "request destination origin refused",
            }),
          })
        )
      );
    })
  );

  it.effect("refuses invalid destinations before invoking the browser transport", () =>
    Effect.gen(function* () {
      let executions = 0;

      const httpClient = makeHttpClient((request) => {
        executions++;

        return Effect.succeed(responseJson(request, { ok: true }));
      });

      const client = yield* makePolicyTestClient(
        Layer.succeed(HttpClient.HttpClient, httpClient),
        "web-auth"
      );

      const exit = yield* client.get("not a URL").pipe(Effect.exit);

      expect(executions).toBe(0);
      expect(exit).toEqual(
        Exit.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({
              request: HttpClientRequest.make("GET")("https://browser-api.invalid"),
              description: "request destination invalid",
            }),
          })
        )
      );
    })
  );

  it.effect("aborts an unread redirect response before refusing its destination", () =>
    Effect.gen(function* () {
      let executions = 0;
      let aborted = false;

      const markAborted = (): void => {
        aborted = true;
      };

      const httpClient = HttpClient.make((request, _url, signal) => {
        executions++;
        signal.addEventListener("abort", markAborted, { once: true });

        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(new ReadableStream<Uint8Array>(), {
              status: 302,
              headers: { location: "https://attacker.example/collect" },
            })
          )
        );
      });

      const client = yield* httpClient.pipe(
        Layer.succeed(HttpClient.HttpClient),
        makePolicyTestClient
      );

      const exit = yield* client.get("https://api.test.fidyapp.com/redirect").pipe(Effect.exit);

      expect(executions).toBe(1);
      expect(aborted).toBe(true);
      const diagnosticRequest = HttpClientRequest.make("GET")("https://browser-api.invalid");
      expect(exit).toEqual(
        Exit.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.DecodeError({
              request: diagnosticRequest,
              response: HttpClientResponse.fromWeb(
                diagnosticRequest,
                new Response(null, { status: 302 })
              ),
              description: "redirect response refused",
            }),
          })
        )
      );
    })
  );

  it.effect("stops consuming a response after the boundary byte cap", () =>
    Effect.gen(function* () {
      const oversized = new Uint8Array(64 * 1024 + 1);

      const httpClient = makeHttpClient((request) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(oversized, { headers: { "content-type": "application/json" } })
          )
        )
      );

      const client = yield* makePolicyTestClient(
        Layer.succeed(HttpClient.HttpClient, httpClient),
        "web-auth"
      );

      const exit = yield* client.get("https://api.test.fidyapp.com/large").pipe(Effect.exit);

      const diagnosticRequest = HttpClientRequest.make("GET")("https://browser-api.invalid");
      expect(exit).toEqual(
        Exit.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.DecodeError({
              request: diagnosticRequest,
              response: HttpClientResponse.fromWeb(
                diagnosticRequest,
                new Response(null, {
                  headers: { "content-type": "application/json" },
                })
              ),
            }),
          })
        )
      );
    })
  );

  it.effect("rejects a declared response length above the boundary byte cap", () =>
    Effect.gen(function* () {
      const httpClient = makeHttpClient((request) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response("{}", {
              headers: {
                "content-length": String(64 * 1024 + 1),
                "content-type": "application/json",
              },
            })
          )
        )
      );

      const client = yield* makePolicyTestClient(
        Layer.succeed(HttpClient.HttpClient, httpClient),
        "web-auth"
      );

      const exit = yield* client.get("https://api.test.fidyapp.com/large").pipe(Effect.exit);

      const diagnosticRequest = HttpClientRequest.make("GET")("https://browser-api.invalid");
      expect(exit).toEqual(
        Exit.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.DecodeError({
              request: diagnosticRequest,
              response: HttpClientResponse.fromWeb(
                diagnosticRequest,
                new Response(null, {
                  headers: { "content-type": "application/json" },
                })
              ),
            }),
          })
        )
      );
    })
  );

  it.effect("keeps credentials out of transport failure diagnostics", () =>
    Effect.gen(function* () {
      const secret = "secret-proof-value";

      const httpClient = makeHttpClient((request) => {
        const credentialed = request.pipe(
          HttpClientRequest.setHeader("authorization", `Bearer ${secret}`)
        );

        return Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({
              request: credentialed,
              cause: new Error(secret),
              description: secret,
            }),
          })
        );
      });

      const client = yield* makePolicyTestClient(
        Layer.succeed(HttpClient.HttpClient, httpClient),
        "enrollment"
      );

      const exit = yield* client.post("https://api.test.fidyapp.com/submit").pipe(Effect.exit);

      expect(exit).toEqual(
        Exit.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({
              request: HttpClientRequest.make("POST")("https://browser-api.invalid"),
            }),
          })
        )
      );
    })
  );

  it.effect("sanitizes request encoding failures from the underlying transport", () =>
    Effect.gen(function* () {
      const httpClient = makeHttpClient((request) =>
        Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.EncodeError({
              request,
              cause: new Error("sensitive encoder detail"),
            }),
          })
        )
      );

      const client = yield* httpClient.pipe(
        Layer.succeed(HttpClient.HttpClient),
        makePolicyTestClient
      );

      const exit = yield* client.post("https://api.test.fidyapp.com/write").pipe(Effect.exit);

      expect(exit).toEqual(
        Exit.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.EncodeError({
              request: HttpClientRequest.make("POST")("https://browser-api.invalid"),
            }),
          })
        )
      );
    })
  );

  it.effect("retries one transport failure only for safe request methods", () =>
    Effect.gen(function* () {
      const executions: Array<string> = [];

      const httpClient = makeHttpClient((request) => {
        executions.push(request.method);

        return Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request }),
          })
        );
      });

      const client = yield* httpClient.pipe(
        Layer.succeed(HttpClient.HttpClient),
        makePolicyTestClient
      );

      yield* client.get("https://api.test.fidyapp.com/read").pipe(Effect.exit);
      yield* client.head("https://api.test.fidyapp.com/read-metadata").pipe(Effect.exit);
      yield* client.post("https://api.test.fidyapp.com/write").pipe(Effect.exit);

      expect(executions).toEqual(["GET", "GET", "HEAD", "HEAD", "POST"]);
    })
  );

  it.effect("uses credentialed manual no-store Fetch requests at every browser boundary", () =>
    Effect.gen(function* () {
      const requestOptions: Array<RequestInit> = [];

      const fakeFetch: typeof globalThis.fetch = Object.assign(
        (_input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
          requestOptions.push(init ?? {});

          return Promise.resolve(
            new Response("{}", { headers: { "content-type": "application/json" } })
          );
        },
        { preconnect: globalThis.fetch.preconnect }
      );

      yield* Effect.forEach(
        ["canonical", "web-auth", "enrollment"] as const,
        Effect.fnUntraced(function* (boundary) {
          const client = yield* makePolicyTestClient(FetchHttpClient.layer, boundary);
          yield* client
            .get("https://api.test.fidyapp.com/policy")
            .pipe(Effect.provideService(FetchHttpClient.Fetch, fakeFetch));
        }),
        { discard: true }
      );

      expect(requestOptions).toHaveLength(3);

      for (const options of requestOptions) {
        expect(options).toMatchObject({
          credentials: "include",
          redirect: "manual",
          cache: "no-store",
        });
      }
    })
  );
});

const waitForAssertion = (assertion: () => void): Effect.Effect<void, Cause.UnknownError> =>
  Effect.tryPromise(() => vi.waitFor(assertion));

describe("canonical browser transport", () => {
  it.effect("keeps the typed Atom client while substituting only HttpClient", () =>
    Effect.gen(function* () {
      const requests: string[] = [];

      const httpClient = makeHttpClient((request) => {
        requests.push(request.url);

        return Effect.succeed(
          responseJson(request, {
            data: { url: "https://upgrade.fidyapp.com" },
            next: [],
          })
        );
      });

      const client = makeFidyClient({
        apiOrigin: "https://api.test.fidyapp.com",
        httpClient: Layer.succeed(HttpClient.HttpClient, httpClient),
      });

      const atom = client.query("subscription", "getUpgradeUrl", {
        serializationKey: "upgrade",
      });

      const registry = AtomRegistry.make();
      const unmount = registry.mount(atom);

      try {
        const response = yield* AtomRegistry.getResult(registry, atom);

        expect(response.data.url.href).toBe("https://upgrade.fidyapp.com/");
        expect(requests).toEqual(["https://api.test.fidyapp.com/subscription/upgrade-url"]);
      } finally {
        unmount();
        registry.dispose();
      }
    })
  );

  it.effect("keeps malformed schemas and HTTP failures as distinguishable boundary defects", () =>
    Effect.gen(function* () {
      const malformedClient = makeFidyClient({
        apiOrigin: "https://api.test.fidyapp.com",
        httpClient: Layer.succeed(
          HttpClient.HttpClient,
          makeHttpClient((request) =>
            Effect.succeed(responseJson(request, { unexpected: "secret parser material" }))
          )
        ),
      });

      const malformedAtom = malformedClient.query("subscription", "getUpgradeUrl", {});
      const malformedRegistry = AtomRegistry.make();
      const unmountMalformed = malformedRegistry.mount(malformedAtom);

      const transportClient = makeFidyClient({
        apiOrigin: "https://api.test.fidyapp.com",
        httpClient: Layer.succeed(
          HttpClient.HttpClient,
          makeHttpClient((request) =>
            Effect.fail(
              new HttpClientError.HttpClientError({
                reason: new HttpClientError.TransportError({ request }),
              })
            )
          )
        ),
      });

      const transportAtom = transportClient.query("subscription", "getUpgradeUrl", {});
      const transportRegistry = AtomRegistry.make();
      const unmountTransport = transportRegistry.mount(transportAtom);

      try {
        const malformedExit = yield* Effect.exit(
          AtomRegistry.getResult(malformedRegistry, malformedAtom)
        );

        const transportExit = yield* Effect.exit(
          AtomRegistry.getResult(transportRegistry, transportAtom)
        );

        expect(Exit.isFailure(malformedExit)).toBe(true);
        expect(Exit.isFailure(transportExit)).toBe(true);

        expect(boundaryExitKind(malformedExit)).toBe("schema-defect");
        expect(boundaryExitKind(transportExit)).toBe("http-defect");
      } finally {
        unmountMalformed();
        malformedRegistry.dispose();
        unmountTransport();
        transportRegistry.dispose();
      }
    })
  );

  it.effect("preserves endpoint-declared failures as typed product outcomes", () =>
    Effect.gen(function* () {
      const httpClient = makeHttpClient((request) =>
        Effect.succeed(
          responseJson(
            request,
            {
              error: { code: "unauthenticated", message: "Authentication expired." },
              next: [],
            },
            401
          )
        )
      );

      const client = makeFidyClient({
        apiOrigin: "https://api.test.fidyapp.com",
        httpClient: Layer.succeed(HttpClient.HttpClient, httpClient),
      });

      const atom = client.query("identity", "getCurrentUser", {});
      const registry = AtomRegistry.make();
      const unmount = registry.mount(atom);

      try {
        const exit = yield* Effect.exit(AtomRegistry.getResult(registry, atom));
        expect(boundaryExitKind(exit)).toBe("typed-failure");
      } finally {
        unmount();
        registry.dispose();
      }
    })
  );

  it.effect("decodes a one-time PAT disclosure into redacted shared client state", () =>
    Effect.gen(function* () {
      const rawBearer = "fin_created1_abcdefghijklmnopqrstuvwxyz0123456789ABCD";

      const httpClient = makeHttpClient((request) =>
        Effect.succeed(responseJson(request, manualPATDisclosureBody(rawBearer)))
      );

      const client = makeFidyClient({
        apiOrigin: "https://api.test.fidyapp.com",
        httpClient: Layer.succeed(HttpClient.HttpClient, httpClient),
      });

      const mutation = client.mutation("pats", "createManualPAT", {});
      const registry = AtomRegistry.make();
      const unmount = registry.mount(mutation);

      try {
        registry.set(mutation, {
          payload: {
            requestId: ManualPATRequestId.make("0d3e1c52-8c92-4c94-9d2f-5c7d0aef2d61"),
            grant: {
              recipientLabel: PATRecipientLabel.make("Automatización casa"),
              scopes: ["read", "dashboard"],
              lifetimeDays: 90,
              reviewExpiresAt: DateTime.makeUnsafe("2026-04-01T00:00:00Z"),
            },
          },
        });

        const response = yield* AtomRegistry.getResult(registry, mutation);

        expect(response.data.pat.shortId).toBe("created1");
        expect(Redacted.value(response.data.bearer)).toBe(rawBearer);
        expect(Redacted.isRedacted(response.data.bearer)).toBe(true);

        const serialized = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(
          registry.get(mutation)
        );

        expect(serialized).not.toContain(rawBearer);
      } finally {
        unmount();
        registry.dispose();
      }
    })
  );

  it.effect("submits one staged statement reference and decodes visible queued status", () =>
    Effect.gen(function* () {
      const requests: Array<Readonly<{ body: string; url: string }>> = [];

      const httpClient = makeHttpClient((request) => {
        requests.push({ body: requestBodyText(request), url: request.url });

        return Effect.succeed(responseJson(request, queuedStatementSubmissionBody, 202));
      });

      const client = makeFidyClient({
        apiOrigin: "https://api.test.fidyapp.com",
        httpClient: Layer.succeed(HttpClient.HttpClient, httpClient),
      });

      const payload = yield* Schema.decodeEffect(SubmitForExtractionInput)({
        idempotencyKey: "20000000-0000-4000-8000-000000000201",
        reference: {
          byteLength: 42,
          sha256: "a".repeat(64),
          stagingId: "30000000-0000-4000-8000-000000000301",
        },
      });

      const mutation = client.mutation("ingestion", "submitForExtraction", {});
      const registry = AtomRegistry.make();
      const unmount = registry.mount(mutation);

      try {
        registry.set(mutation, { payload });
        const response = yield* AtomRegistry.getResult(registry, mutation);

        expect(response.data.status).toBe("queued");
        expect(
          requests.map(({ body, url }) => ({
            body: Schema.decodeUnknownSync(SentStatementSubmission)(
              Schema.decodeSync(Schema.fromJsonString(Schema.Unknown))(body)
            ),
            url,
          }))
        ).toEqual([
          {
            body: {
              idempotencyKey: "20000000-0000-4000-8000-000000000201",
              reference: {
                byteLength: 42,
                sha256: "a".repeat(64),
                stagingId: "30000000-0000-4000-8000-000000000301",
              },
            },
            url: "https://api.test.fidyapp.com/ingestion/statements",
          },
        ]);
      } finally {
        unmount();
        registry.dispose();
      }
    })
  );

  it.effect("serializes exact half-open UTC Transaction bounds through the derived client", () =>
    Effect.gen(function* () {
      const requests: Array<
        Readonly<{
          url: string;
          from: Option.Option<string>;
          to: Option.Option<string>;
        }>
      > = [];

      const httpClient = makeHttpClient((request) => {
        requests.push({
          url: request.url,
          from: UrlParams.getFirst(request.urlParams, "from"),
          to: UrlParams.getFirst(request.urlParams, "to"),
        });

        return Effect.succeed(responseJson(request, { data: [], next: [] }));
      });

      const client = makeFidyClient({
        apiOrigin: "https://api.test.fidyapp.com",
        httpClient: Layer.succeed(HttpClient.HttpClient, httpClient),
      });

      const atom = client.query("transactions", "listTransactions", {
        query: {
          from: DateTime.makeUnsafe("2026-03-01T05:00:00Z"),
          to: DateTime.makeUnsafe("2026-04-01T04:00:00Z"),
        },
      });

      const registry = AtomRegistry.make();
      const unmount = registry.mount(atom);

      try {
        yield* AtomRegistry.getResult(registry, atom);
        expect(requests).toEqual([
          {
            url: "https://api.test.fidyapp.com/transactions",
            from: Option.some("2026-03-01T05:00:00.000Z"),
            to: Option.some("2026-04-01T04:00:00.000Z"),
          },
        ]);
      } finally {
        unmount();
        registry.dispose();
      }
    })
  );

  it.effect("preserves query data through a real refresh failure and retries the same atom", () =>
    Effect.gen(function* () {
      const refreshResponse = yield* Deferred.make<HttpClientResponse.HttpClientResponse>();
      let requestCount = 0;
      let pendingRequest = Option.none<HttpClientRequest.HttpClientRequest>();

      const httpClient = makeHttpClient((request) => {
        requestCount += 1;

        if (requestCount === 1 || requestCount === 3) {
          return Effect.succeed(responseJson(request, { data: [], next: [] }));
        }

        pendingRequest = Option.some(request);

        return Deferred.await(refreshResponse);
      });

      const client = makeFidyClient({
        apiOrigin: "https://api.test.fidyapp.com",
        httpClient: Layer.succeed(HttpClient.HttpClient, httpClient),
      });

      const atom = client.query("transactions", "listTransactions", { query: {} });
      const registry = AtomRegistry.make();
      const unmount = registry.mount(atom);

      try {
        yield* AtomRegistry.getResult(registry, atom);
        expect(canonicalPhase(registry.get(atom))).toEqual({ phase: "Ready", waiting: false });

        registry.refresh(atom);
        yield* waitForAssertion(() => expect(requestCount).toBe(2));
        expect(canonicalPhase(registry.get(atom))).toEqual({ phase: "Ready", waiting: true });

        const failedRefresh = yield* Effect.forkChild(
          Effect.result(AtomRegistry.getResult(registry, atom)),
          { startImmediately: true }
        );

        yield* Deferred.succeed(
          refreshResponse,
          responseJson(
            Option.getOrThrow(pendingRequest),
            {
              error: {
                code: "validation_failed",
                message: "The query was rejected.",
                fields: [],
              },
              next: [],
            },
            400
          )
        );
        yield* Fiber.join(failedRefresh);
        yield* waitForAssertion(() => expect(AsyncResult.isFailure(registry.get(atom))).toBe(true));
        expect(canonicalPhase(registry.get(atom))).toEqual({ phase: "Ready", waiting: false });
        expect(canonicalFailurePhase(registry.get(atom))).toEqual(Option.some("DeclaredFailure"));

        registry.refresh(atom);
        yield* waitForAssertion(() => expect(requestCount).toBe(3));
        yield* waitForAssertion(() => expect(AsyncResult.isSuccess(registry.get(atom))).toBe(true));
        yield* AtomRegistry.getResult(registry, atom);
        expect(canonicalPhase(registry.get(atom))).toEqual({ phase: "Ready", waiting: false });
      } finally {
        unmount();
        registry.dispose();
      }
    })
  );

  it.effect(
    "recovers an unavailable Consent read only after an explicit fresh successful read",
    () =>
      Effect.gen(function* () {
        const recovery = yield* Deferred.make<HttpClientResponse.HttpClientResponse>();
        let requests = 0;
        let pendingRequest = Option.none<HttpClientRequest.HttpClientRequest>();

        const client = makeWebAuthClient({
          apiOrigin: policyTestOrigin,
          httpClient: Layer.succeed(
            HttpClient.HttpClient,
            makeHttpClient((request) => {
              requests++;

              if (requests === 1) return Effect.succeed(responseJson(request, {}, 503));
              pendingRequest = Option.some(request);

              return Deferred.await(recovery);
            })
          ),
        });

        const atom = client.query("processingConsent", "status", {
          timeToLive: "0 seconds",
          reactivityKeys: ["processing-consent"],
        });

        const registry = AtomRegistry.make();
        const unmount = registry.mount(atom);

        try {
          yield* Effect.exit(AtomRegistry.getResult(registry, atom));
          expect(canonicalPhase(registry.get(atom))).toEqual({ phase: "Failure", waiting: false });
          expect(requests).toBe(1);
          registry.refresh(atom);
          yield* waitForAssertion(() => expect(requests).toBe(2));
          expect(canonicalPhase(registry.get(atom))).toEqual({ phase: "Failure", waiting: true });
          yield* Deferred.succeed(
            recovery,
            responseJson(Option.getOrThrow(pendingRequest), { status: "Granted", withdrawal: null })
          );
          yield* waitForAssertion(() =>
            expect(AsyncResult.isSuccess(registry.get(atom))).toBe(true)
          );
          yield* AtomRegistry.getResult(registry, atom);
          expect(canonicalPhase(registry.get(atom))).toEqual({ phase: "Ready", waiting: false });
          expect(canonicalFailurePhase(registry.get(atom))).toEqual(Option.none());
          expect(canonicalReadyValue(registry.get(atom))).toEqual(
            Option.some({ status: "Granted", withdrawal: null })
          );
          expect(requests).toBe(2);
        } finally {
          unmount();
          registry.dispose();
        }
      })
  );

  it.effect("classifies a real initial declared failure without previous data", () =>
    Effect.gen(function* () {
      const httpClient = makeHttpClient((request) =>
        Effect.succeed(
          responseJson(
            request,
            {
              error: { code: "validation_failed", message: "The query was rejected.", fields: [] },
              next: [],
            },
            400
          )
        )
      );

      const client = makeFidyClient({
        apiOrigin: "https://api.test.fidyapp.com",
        httpClient: Layer.succeed(HttpClient.HttpClient, httpClient),
      });

      const atom = client.query("transactions", "listTransactions", { query: {} });
      const registry = AtomRegistry.make();
      const unmount = registry.mount(atom);

      try {
        yield* Effect.result(AtomRegistry.getResult(registry, atom));
        expect(canonicalPhase(registry.get(atom)).phase).toBe("Failure");
        expect(canonicalFailurePhase(registry.get(atom))).toEqual(Option.some("DeclaredFailure"));
      } finally {
        unmount();
        registry.dispose();
      }
    })
  );

  it.effect.each([
    ["defect", Effect.die("private decoder defect"), "BoundaryFailure"],
    ["interruption", Effect.interrupt, "Interrupted"],
  ] as const)(
    "classifies a real initial %s without exposing its Cause",
    Effect.fnUntraced(function* ([_label, request, tag]) {
      const httpClient = makeHttpClient(() => request);

      const client = makeFidyClient({
        apiOrigin: "https://api.test.fidyapp.com",
        httpClient: Layer.succeed(HttpClient.HttpClient, httpClient),
      });

      const atom = client.query("transactions", "listTransactions", { query: {} });
      const registry = AtomRegistry.make();
      const unmount = registry.mount(atom);

      try {
        yield* AtomRegistry.getResult(registry, atom).pipe(Effect.result, Effect.exit);
        yield* waitForAssertion(() => expect(AsyncResult.isFailure(registry.get(atom))).toBe(true));
        expect(canonicalPhase(registry.get(atom)).phase).toBe("Failure");
        expect(canonicalFailurePhase(registry.get(atom))).toEqual(Option.some(tag));
      } finally {
        unmount();
        registry.dispose();
      }
    })
  );

  it.effect(
    "starts the same canonical query without prior-principal success in a replacement registry",
    () =>
      Effect.gen(function* () {
        const httpClient = makeHttpClient((request) =>
          Effect.succeed(responseJson(request, { data: [], next: [] }))
        );

        const client = makeFidyClient({
          apiOrigin: "https://api.test.fidyapp.com",
          httpClient: Layer.succeed(HttpClient.HttpClient, httpClient),
        });

        const atom = client.query("transactions", "listTransactions", { query: {} });
        const priorRegistry = AtomRegistry.make();
        const priorUnmount = priorRegistry.mount(atom);
        yield* AtomRegistry.getResult(priorRegistry, atom);
        expect(canonicalPhase(priorRegistry.get(atom)).phase).toBe("Ready");
        priorUnmount();
        priorRegistry.dispose();

        const replacementRegistry = AtomRegistry.make();
        expect(canonicalPhase(replacementRegistry.get(atom)).phase).toBe("Initial");
        replacementRegistry.dispose();
      })
  );

  it.effect("notifies the authentication lifetime when the canonical API rejects the session", () =>
    Effect.gen(function* () {
      let expirations = 0;

      const httpClient = makeHttpClient((request) =>
        Effect.succeed(
          responseJson(
            request,
            {
              error: { code: "unauthenticated", message: "Authentication expired." },
              next: [],
            },
            401
          )
        )
      );

      const client = makeFidyClient({
        apiOrigin: "https://api.test.fidyapp.com",
        httpClient: Layer.succeed(HttpClient.HttpClient, httpClient),
        observer: { onAuthenticationExpired: () => expirations++ },
      });

      const atom = client.query("identity", "getCurrentUser", {});
      const registry = AtomRegistry.make();
      const unmount = registry.mount(atom);

      try {
        yield* Effect.result(AtomRegistry.getResult(registry, atom));
        expect(expirations).toBe(1);
      } finally {
        unmount();
        registry.dispose();
      }
    })
  );
});

describe("native browser response lifetime", () => {
  it.effect("keeps the standalone hosted channel bound across propose, progress and delivery", () =>
    Effect.gen(function* () {
      const binding = "10000000-0000-4000-8000-000000000001";

      const { turnId } = yield* Schema.decodeEffect(HostedTurnProgressRequest)({
        turnId: "20000000-0000-4000-8000-000000000001",
      });

      const first = yield* Schema.decodeEffect(HostedTurnRequest)({ text: "Consulta local" });
      const second = yield* Schema.decodeEffect(HostedTurnRequest)({ text: "Otra consulta" });
      const signal = yield* Effect.abortSignal;
      const receipt = "a".repeat(64);

      const requests: Array<
        Readonly<{ path: string; method: string; binding: string; body: unknown }>
      > = [];

      let refused = false;
      let rechecks = 0;

      const client = makeHostedTurnClient({
        apiOrigin: policyTestOrigin,
        session: {
          binding,
          signal,
          recheck: () => {
            rechecks++;
          },
        },
        httpClient: Layer.succeed(
          HttpClient.HttpClient,
          makeHttpClient((request) => {
            const path = new URL(request.url).pathname;
            requests.push({
              path,
              method: request.method,
              binding: request.headers["fidy-session-binding"] ?? "",
              body: JSON.parse(requestBodyText(request)),
            });

            if (refused) {
              return Effect.succeed(responseJson(request, { status: "unauthenticated" }, 401));
            }

            if (path.endsWith("/delivery")) {
              return Effect.succeed(responseJson(request, { status: "completed" }, 200));
            }

            return Effect.succeed(responseJson(request, { status: "processing", turnId }, 202));
          })
        ),
      });

      const registry = AtomRegistry.make();

      try {
        const context = yield* Layer.build(registry.get(client.runtime.layer)).pipe(Effect.scoped);
        const api = Context.get(context, client);
        expect(yield* api.hostedTurn.propose({ payload: first })).toEqual({
          status: "processing",
          turnId,
        });
        expect(yield* api.hostedTurn.progress({ payload: { turnId } })).toEqual({
          status: "processing",
          turnId,
        });
        expect(yield* api.hostedTurn.acknowledge({ payload: { turnId, receipt } })).toEqual({
          status: "completed",
        });
        refused = true;
        const result = yield* api.hostedTurn.propose({ payload: second }).pipe(Effect.exit);
        expect(Exit.isFailure(result)).toBe(true);
        expect(requests).toEqual([
          { path: "/web/hosted-turns", method: "POST", binding, body: { text: "Consulta local" } },
          { path: "/web/hosted-turns/progress", method: "POST", binding, body: { turnId } },
          {
            path: "/web/hosted-turns/delivery",
            method: "POST",
            binding,
            body: { turnId, receipt },
          },
          { path: "/web/hosted-turns", method: "POST", binding, body: { text: "Otra consulta" } },
        ]);
        expect(rechecks).toBe(1);
      } finally {
        registry.dispose();
      }
    })
  );
  it.effect("owns response cleanup for each request's replacement native transport", () =>
    Effect.gen(function* () {
      let unexpectedRequests = 0;

      const client = yield* makePolicyTestClient(FetchHttpClient.layer, "web-auth").pipe(
        Effect.provideService(
          FetchHttpClient.Fetch,
          Object.assign(() => {
            unexpectedRequests++;

            return Promise.reject(new Error("stale build transport"));
          }, globalThis.fetch)
        )
      );

      yield* Effect.forEach(
        ["first request", "second request"],
        Effect.fnUntraced(function* (payload) {
          let cancellations = 0;

          const body = new ReadableStream<Uint8Array>({
            start(controller): void {
              controller.enqueue(new Uint8Array(65_537));
            },
            cancel(): Promise<void> {
              cancellations++;

              return Promise.withResolvers<void>().promise;
            },
          });

          const replacementFetch = fetchResolving(new Response(body));

          const exit = yield* client
            .post(`${policyTestOrigin}/work`, {
              body: yield* HttpClientRequest.bodyJson(HttpClientRequest.post("/"), {
                payload,
              }).pipe(Effect.map(requestBodyOf)),
            })
            .pipe(Effect.provideService(FetchHttpClient.Fetch, replacementFetch), Effect.exit);

          expect(Exit.isFailure(exit)).toBe(true);
          expect(cancellations).toBe(1);
          expect(body.locked).toBe(false);
        }),
        { discard: true }
      );

      expect(unexpectedRequests).toBe(0);
    })
  );
  it.effect("decodes native no-content logout while releasing its empty browser body stream", () =>
    Effect.gen(function* () {
      let cancellations = 0;

      const body = new ReadableStream<Uint8Array>({
        cancel(): Promise<void> {
          cancellations++;

          return Promise.withResolvers<void>().promise;
        },
      });

      const response = new Response(null, { status: 204 });
      Object.defineProperty(response, "body", { value: body });
      const client = makeWebAuthClient({ apiOrigin: policyTestOrigin });
      const registry = AtomRegistry.make();

      try {
        const context = yield* Layer.build(registry.get(client.runtime.layer)).pipe(
          Effect.provideService(FetchHttpClient.Fetch, fetchResolving(response)),
          Effect.scoped
        );

        const result = yield* client
          .use((transport) => transport.browserLogin.logout())
          .pipe(Effect.provide(context));

        expect(result).toBeUndefined();
        expect(cancellations).toBe(1);
        expect(body.locked).toBe(false);
      } finally {
        registry.dispose();
      }
    })
  );
  it.effect("accepts a no-content response without requiring a native body reader", () =>
    Effect.gen(function* () {
      const client = yield* makePolicyTestClient(FetchHttpClient.layer, "web-auth").pipe(
        Effect.provideService(
          FetchHttpClient.Fetch,
          Object.assign(
            () => Promise.resolve(new Response(null, { status: 204 })),
            globalThis.fetch
          )
        )
      );

      const response = yield* client.post(`${policyTestOrigin}/work`);
      expect(response.status).toBe(204);
    })
  );
  it.effect("releases late response headers after their request was interrupted", () =>
    Effect.gen(function* () {
      const started = Deferred.makeUnsafe<void>();
      const cancelled = Deferred.makeUnsafe<void>();
      const pendingResponse = Promise.withResolvers<Response>();

      const body = new ReadableStream<Uint8Array>({
        cancel(): Promise<void> {
          Deferred.doneUnsafe(cancelled, Effect.void);

          return Promise.reject(new Error("private cancellation failure"));
        },
      });

      const client = yield* makePolicyTestClient(FetchHttpClient.layer, "web-auth").pipe(
        Effect.provideService(
          FetchHttpClient.Fetch,
          Object.assign(() => {
            Deferred.doneUnsafe(started, Effect.void);

            return pendingResponse.promise;
          }, globalThis.fetch)
        )
      );

      const fiber = yield* Effect.forkChild(client.post(`${policyTestOrigin}/work`));
      yield* Deferred.await(started);
      yield* Fiber.interrupt(fiber);
      pendingResponse.resolve(new Response(body));
      yield* Deferred.await(cancelled);
      yield* Effect.yieldNow;
      const exit = yield* Fiber.await(fiber);
      expect(Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause)).toBe(true);
      expect(body.locked).toBe(false);
    })
  );
  it.effect("refuses malformed native body chunks and releases their reader", () =>
    Effect.gen(function* () {
      let cancellations = 0;

      const body = new ReadableStream<string>({
        start(controller): void {
          controller.enqueue("private malformed native chunk");
        },
        cancel(): Promise<void> {
          cancellations++;

          return Promise.withResolvers<void>().promise;
        },
      });

      const client = yield* makePolicyTestClient(FetchHttpClient.layer, "web-auth").pipe(
        Effect.provideService(FetchHttpClient.Fetch, fetchResolving(new Response(body)))
      );

      const exit = yield* client.post(`${policyTestOrigin}/work`).pipe(Effect.exit);
      expect(Exit.isFailure(exit)).toBe(true);
      expect(cancellations).toBe(1);
      expect(body.locked).toBe(false);
      expect(String(exit)).not.toContain("private malformed native chunk");
    })
  );

  (["overflow", "declared-overflow", "redirect", "success", "read-error"] as const).forEach(
    (mode) => {
      it.effect(`releases the native reader for ${mode} without waiting for cancellation`, () =>
        Effect.gen(function* () {
          let cancellations = 0;

          const body = new ReadableStream<Uint8Array>({
            start(controller): void {
              if (mode === "overflow") controller.enqueue(new Uint8Array(65_537));

              if (mode === "success") {
                controller.enqueue(new Uint8Array());
                controller.enqueue(new TextEncoder().encode("{}"));
                controller.close();
              }

              if (mode === "read-error") controller.error(new Error("private body error"));
            },
            cancel(): Promise<void> {
              cancellations++;

              return Promise.withResolvers<void>().promise;
            },
          });

          const response = new Response(body, {
            status: mode === "redirect" ? 302 : 200,
            headers: mode === "declared-overflow" ? { "content-length": "65537" } : {},
          });

          const client = yield* makePolicyTestClient(FetchHttpClient.layer, "web-auth").pipe(
            Effect.provideService(FetchHttpClient.Fetch, fetchResolving(response))
          );

          const exit = yield* client.post(`${policyTestOrigin}/work`).pipe(Effect.exit);
          expect(Exit.isSuccess(exit)).toBe(mode === "success");
          expect(body.locked).toBe(false);

          expect(mode === "success" || mode === "read-error" || cancellations === 1).toBe(true);
        })
      );
    }
  );

  (["timeout", "interruption"] as const).forEach((mode) => {
    it.effect(`settles ${mode} while native cancellation remains pending`, () =>
      Effect.gen(function* () {
        const started = Deferred.makeUnsafe<void>();
        let cancellations = 0;

        const body = new ReadableStream<Uint8Array>(
          {
            pull(): void {
              Deferred.doneUnsafe(started, Effect.void);
            },
            cancel(): Promise<void> {
              cancellations++;

              return Promise.withResolvers<void>().promise;
            },
          },
          { highWaterMark: 0 }
        );

        const client = yield* makePolicyTestClient(FetchHttpClient.layer, "web-auth").pipe(
          Effect.provideService(FetchHttpClient.Fetch, fetchResolving(new Response(body)))
        );

        const fiber = yield* Effect.forkChild(client.post(`${policyTestOrigin}/work`));
        yield* Deferred.await(started);

        if (mode === "timeout") yield* TestClock.adjust("10 seconds");
        else yield* Fiber.interrupt(fiber);
        const exit = yield* Fiber.await(fiber);
        expect(Exit.isFailure(exit)).toBe(true);
        expect(cancellations).toBe(1);
        expect(body.locked).toBe(false);
      })
    );
  });
});

it.effect("fails an outstanding response read on abort even when native cancel throws", () => {
  const abort = new AbortController();

  return Effect.gen(function* () {
    const body = new ReadableStream<Uint8Array>();
    const getReader = body.getReader.bind(body);
    let cancellations = 0;
    Object.defineProperty(body, "getReader", {
      value: (): ReturnType<typeof getReader> => {
        const reader = getReader();
        reader.cancel = (): Promise<void> => {
          cancellations++;
          throw new Error("private cleanup reason");
        };

        return reader;
      },
    });

    const response = ownNativeResponse({
      response: new Response(body),
      signal: Option.some(abort.signal),
    });

    const read = Option.getOrThrow(Option.fromNullishOr(response.body)).getReader().read();
    const failed = expect(read).rejects.toThrow("Response body aborted");
    abort.abort("private abort reason");
    yield* Effect.tryPromise({
      try: () => failed,
      catch: (cause: unknown) => new NativeLifetimeTestFailed({ cause }),
    });
    expect(body.locked).toBe(false);
    expect(cancellations).toBe(1);
  });
});

(["throw", "reject", "pending"] as const).forEach((cleanup) => {
  (["chunk", "eof", "error"] as const).forEach((late) => {
    it.effect(`keeps abort final after late ${late} with ${cleanup} cleanup`, () => {
      const abort = new AbortController();

      return Effect.gen(function* () {
        const end = { done: true as const, value: undefined };
        const nativeRead = Promise.withResolvers<typeof end | { done: false; value: Uint8Array }>();
        const started = Promise.withResolvers<void>();
        let cancellations = 0;
        let releases = 0;
        const body = new ReadableStream<Uint8Array>();
        const acquire = body.getReader.bind(body);
        Object.defineProperty(body, "getReader", {
          value: (): ReturnType<typeof acquire> => {
            const reader = acquire();
            reader.read = (): typeof nativeRead.promise => {
              started.resolve();

              return nativeRead.promise;
            };

            reader.cancel = (): Promise<void> => {
              cancellations++;
              abort.abort();

              if (cleanup === "throw") throw new Error("private cancel failure");

              return cleanup === "reject"
                ? Promise.reject(new Error("private cancel failure"))
                : Promise.withResolvers<void>().promise;
            };

            const release = reader.releaseLock.bind(reader);
            reader.releaseLock = (): void => {
              releases++;
              release();
            };

            return reader;
          },
        });

        const response = ownNativeResponse({
          response: new Response(body),
          signal: Option.some(abort.signal),
        });

        const reader = Option.getOrThrow(Option.fromNullishOr(response.body)).getReader();
        const pending = reader.read();
        const failed = expect(pending).rejects.toThrow("Response body aborted");
        yield* Effect.tryPromise({
          try: () => started.promise,
          catch: (cause: unknown) => new NativeLifetimeTestFailed({ cause }),
        });
        abort.abort("private abort reason");
        yield* Effect.tryPromise({
          try: () => failed,
          catch: (cause: unknown) => new NativeLifetimeTestFailed({ cause }),
        });

        if (late === "error") nativeRead.reject(new Error("private late error"));
        else {
          nativeRead.resolve(
            late === "eof"
              ? { done: true, value: undefined }
              : { done: false, value: new Uint8Array([1]) }
          );
        }

        yield* Effect.tryPromise({
          try: () => expect(reader.read()).rejects.toThrow("Response body aborted"),
          catch: (cause: unknown) => new NativeLifetimeTestFailed({ cause }),
        });
        expect(body.locked).toBe(false);
        expect(cancellations).toBe(1);
        expect(releases).toBe(1);
      });
    });
  });
});
