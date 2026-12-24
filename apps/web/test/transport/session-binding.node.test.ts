import { Context, Deferred, Effect, Exit, Fiber, Layer, type Scope } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  type HttpClientError,
  type HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import { expect, it } from "@effect/vitest";
import { vi } from "vitest";
import { TestClock } from "effect/testing";
import { bindBrowserSession, coordinateBrowserRequests } from "@/transport/session-binding";
import { loadBrowserSessionBinding } from "@/transport/session-entry";
import { type BrowserHttpBoundary, browserHttpClientLayer } from "@/transport/browser-http-policy";
import { browserClientLayer } from "@/transport/browser-client-layer";

const httpClientOf = (context: Context.Context<HttpClient.HttpClient>): HttpClient.HttpClient =>
  Context.get(context, HttpClient.HttpClient);

[false, true].forEach((interrupted) => {
  it.effect(
    `respects retry pacing and settles after ${interrupted ? "cancellation" : "completion"}`,
    () => {
      const lifetime = new AbortController();

      return Effect.gen(function* () {
        let attempts = 0;
        const started = yield* Deferred.make<void>();

        const respond = Effect.fn(function* (request: HttpClientRequest.HttpClientRequest) {
          attempts += 1;
          yield* Deferred.succeed(started, undefined);

          return HttpClientResponse.fromWeb(
            request,
            attempts === 1
              ? Response.json(
                  { error: { code: "rate_limited", message: "Retry later." }, next: [] },
                  { status: 429, headers: { "retry-after": "1" } }
                )
              : Response.json({})
          );
        });

        const transport = HttpClient.makeWith<
          HttpClientError.HttpClientError,
          never,
          HttpClientError.HttpClientError,
          never
        >(Effect.flatMap(respond), Effect.succeed);

        const services = yield* Layer.build(
          bindBrowserSession({
            transport: Layer.succeed(HttpClient.HttpClient, transport).pipe(
              browserHttpClientLayer("canonical", "https://api.test.fidyapp.com")
            ),
            lifetime: { binding: "session-a", signal: lifetime.signal, recheck: vi.fn() },
          })
        );

        const work = yield* Effect.forkChild(
          Context.get(services, HttpClient.HttpClient).get(
            "https://api.test.fidyapp.com/categories"
          )
        );

        yield* Deferred.await(started);
        yield* TestClock.adjust("1 millis");
        expect(attempts).toBe(1);

        if (interrupted) yield* Fiber.interrupt(work);
        yield* TestClock.adjust("1 second");
        const settled = yield* Fiber.await(work);
        expect(Exit.isSuccess(settled) ? settled.value.status : "interrupted").toBe(
          interrupted ? "interrupted" : 200
        );
        expect(attempts).toBe(interrupted ? 1 : 2);
      }).pipe(Effect.scoped);
    }
  );
});

[false, true].forEach((aborted) => {
  it.effect(
    `shares request capacity across clients and ${aborted ? "cancels queued work on logout" : "releases queued work"}`,
    () => {
      const lifetime = new AbortController();

      return Effect.gen(function* () {
        const held = yield* Deferred.make<void>();
        const occupied = yield* Deferred.make<void>();
        let started = 0;

        const respond = Effect.fn(function* (request: HttpClientRequest.HttpClientRequest) {
          started++;

          if (started === 2) yield* Deferred.succeed(occupied, undefined);
          yield* Deferred.await(held);

          return HttpClientResponse.fromWeb(request, Response.json({}));
        });

        const transport = Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.makeWith<
            HttpClientError.HttpClientError,
            never,
            HttpClientError.HttpClientError,
            never
          >(Effect.flatMap(respond), Effect.succeed)
        );

        const clients = yield* Effect.forEach([0, 1], () =>
          Layer.build(
            bindBrowserSession({
              lifetime: { binding: "same-session", signal: lifetime.signal, recheck: vi.fn() },
              transport: coordinateBrowserRequests({ transport, signal: lifetime.signal }).pipe(
                browserHttpClientLayer("canonical", "https://api.test.fidyapp.com")
              ),
            })
          ).pipe(Effect.map(httpClientOf))
        );

        const first = clients[0];
        const second = clients[1];

        if (first === undefined || second === undefined) throw new Error("Missing test clients");

        const work = yield* Effect.forkChild(
          Effect.all(
            [
              first.get("https://api.test.fidyapp.com/one"),
              second.get("https://api.test.fidyapp.com/two"),
              first.get("https://api.test.fidyapp.com/three"),
            ],
            { concurrency: "unbounded" }
          )
        );

        yield* Deferred.await(occupied);
        yield* Effect.yieldNow;
        expect(started).toBe(2);

        if (aborted) lifetime.abort();
        yield* Deferred.succeed(held, undefined);
        expect(Exit.isSuccess(yield* Fiber.await(work))).toBe(!aborted);
        expect(started).toBe(aborted ? 2 : 3);
      }).pipe(Effect.scoped);
    }
  );
});

it.effect("keeps both display requests available while a hosted progress read is held", () => {
  const lifetime = new AbortController();

  return Effect.gen(function* () {
    const displayed = yield* Deferred.make<void>();
    const started: Array<string> = [];

    const respond = Effect.fn(function* (request: HttpClientRequest.HttpClientRequest) {
      started.push(new URL(request.url).pathname);

      if (started.length === 3) yield* Deferred.succeed(displayed, undefined);

      return yield* Effect.never;
    });

    const httpClient = Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.makeWith<
        HttpClientError.HttpClientError,
        never,
        HttpClientError.HttpClientError,
        never
      >(Effect.flatMap(respond), Effect.succeed)
    );

    const clientFor = (
      boundary: BrowserHttpBoundary
    ): Effect.Effect<HttpClient.HttpClient, never, Scope.Scope> =>
      Layer.build(
        browserClientLayer({
          apiOrigin: "https://api.test.fidyapp.com",
          session: { binding: "same-session", signal: lifetime.signal, recheck: vi.fn() },
          httpClient,
          boundary,
        })
      ).pipe(Effect.map(httpClientOf));

    const hosted = yield* clientFor("hosted-turn");
    const canonical = yield* clientFor("canonical");
    yield* Effect.forkScoped(hosted.post("https://api.test.fidyapp.com/web/hosted-turns/progress"));
    yield* Effect.yieldNow;
    yield* Effect.forkScoped(canonical.get("https://api.test.fidyapp.com/transactions"));
    yield* Effect.forkScoped(canonical.get("https://api.test.fidyapp.com/budgets"));

    yield* Deferred.await(displayed);

    expect(started).toEqual(["/web/hosted-turns/progress", "/transactions", "/budgets"]);
  }).pipe(Effect.scoped);
});

it.effect("retires a streamed response and refuses further requests from the old session", () => {
  const lifetime = new AbortController();

  return Effect.gen(function* () {
    const headersReceived = yield* Deferred.make<void>();
    const canceled = vi.fn();
    const requests = vi.fn();

    const transport = HttpClient.makeWith<
      HttpClientError.HttpClientError,
      never,
      HttpClientError.HttpClientError,
      never
    >(
      Effect.flatMap((request) =>
        Effect.gen(function* () {
          requests();
          expect(request.headers["fidy-session-binding"]).toBe("session-a");

          const response = HttpClientResponse.fromWeb(
            request,
            new Response(new ReadableStream<Uint8Array>({ cancel: canceled }))
          );

          yield* Deferred.succeed(headersReceived, undefined);

          return response;
        })
      ),
      Effect.succeed
    );

    const services = yield* Layer.build(
      bindBrowserSession({
        transport: Layer.succeed(HttpClient.HttpClient, transport).pipe(
          browserHttpClientLayer("canonical", "https://api.test.fidyapp.com")
        ),
        lifetime: { binding: "session-a", signal: lifetime.signal, recheck: vi.fn() },
      })
    );

    const client = Context.get(services, HttpClient.HttpClient);

    const pending = yield* Effect.forkChild(
      client.get("https://api.test.fidyapp.com/transactions")
    );

    yield* Deferred.await(headersReceived);
    yield* Effect.yieldNow;
    lifetime.abort();
    expect(Exit.isFailure(yield* Fiber.await(pending))).toBe(true);
    expect(canceled).toHaveBeenCalledOnce();
    expect(
      Exit.isFailure(yield* Effect.exit(client.get("https://api.test.fidyapp.com/transactions")))
    ).toBe(true);
    expect(requests).toHaveBeenCalledOnce();
  }).pipe(Effect.scoped);
});

[
  { binding: "session-a", status: 200, rechecks: 0 },
  { binding: "session-a", status: 401, rechecks: 1 },
  { binding: "none", status: 401, rechecks: 0 },
].forEach((scenario) => {
  it.effect(
    `handles ${scenario.status} for ${scenario.binding} without replaying a mutation or changing request identity`,
    () => {
      const lifetime = new AbortController();
      const recheck = vi.fn();
      const requests = vi.fn();

      return Effect.gen(function* () {
        const transport = HttpClient.makeWith<
          HttpClientError.HttpClientError,
          never,
          HttpClientError.HttpClientError,
          never
        >(
          Effect.map((request) => {
            requests();
            expect(request.method).toBe("POST");
            expect(request.headers["fidy-session-binding"]).toBe(scenario.binding);

            return HttpClientResponse.fromWeb(
              request,
              new Response(null, { status: scenario.status })
            );
          }),
          Effect.succeed
        );

        const services = yield* Layer.build(
          bindBrowserSession({
            transport: Layer.succeed(HttpClient.HttpClient, transport),
            lifetime: { binding: scenario.binding, signal: lifetime.signal, recheck },
          })
        );

        const reply = yield* Context.get(services, HttpClient.HttpClient).post(
          "https://api.test.fidyapp.com/transactions",
          { headers: { "Fidy-Session-Binding": "untrusted-override" } }
        );

        expect(reply.status).toBe(scenario.status);
        expect(requests).toHaveBeenCalledOnce();
        expect(recheck).toHaveBeenCalledTimes(scenario.rechecks);
      }).pipe(Effect.scoped);
    }
  );
});

it.effect("bootstraps a session identity and signed-out identity through credentialed HTTP", () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ binding: "20000000-0000-4000-8000-000000000003" }))
    .mockResolvedValueOnce(Response.json({ binding: null }));

  return Effect.gen(function* () {
    expect(yield* loadBrowserSessionBinding({ apiOrigin: "https://api.test.fidyapp.com" })).toBe(
      "20000000-0000-4000-8000-000000000003"
    );
    expect(yield* loadBrowserSessionBinding({ apiOrigin: "https://api.test.fidyapp.com" })).toBe(
      "none"
    );
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledWith(
      new URL("https://api.test.fidyapp.com/web/session/binding"),
      expect.objectContaining({ credentials: "include" })
    );
  }).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
});

it.effect("rejects a response completed synchronously as its session is retired", () => {
  const lifetime = new AbortController();
  const recheck = vi.fn();

  return Effect.gen(function* () {
    const transport = HttpClient.makeWith<
      HttpClientError.HttpClientError,
      never,
      HttpClientError.HttpClientError,
      never
    >(
      Effect.map((request) => {
        lifetime.abort();

        return HttpClientResponse.fromWeb(request, new Response(null));
      }),
      Effect.succeed
    );

    const services = yield* Layer.build(
      bindBrowserSession({
        transport: Layer.succeed(HttpClient.HttpClient, transport),
        lifetime: { binding: "session-a", signal: lifetime.signal, recheck },
      })
    );

    expect(
      Exit.isFailure(
        yield* Effect.exit(
          Context.get(services, HttpClient.HttpClient).get("https://api.test.fidyapp.com/user")
        )
      )
    ).toBe(true);
    expect(recheck).not.toHaveBeenCalled();
  }).pipe(Effect.scoped);
});
