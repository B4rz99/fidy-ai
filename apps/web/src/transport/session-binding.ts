import { browserSessionBindingHeader } from "@fidy/server/browser-transport";
import { Effect, Layer, Semaphore } from "effect";
import {
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  type HttpClientResponse,
} from "effect/http";

export type BrowserSessionLifetime = Readonly<{
  binding: string;
  signal: AbortSignal;
  recheck: () => void;
}>;

const concurrentRequests = 2;

const requestPermits = new WeakMap<AbortSignal, Semaphore.Semaphore>();

const permitsFor = (signal: AbortSignal): Semaphore.Semaphore => {
  const existing = requestPermits.get(signal);

  if (existing !== undefined) return existing;
  const permits = Semaphore.makeUnsafe(concurrentRequests);
  requestPermits.set(signal, permits);

  return permits;
};

export const coordinateBrowserRequests = ({
  transport,
  signal,
}: Readonly<{
  transport: Layer.Layer<HttpClient.HttpClient>;
  signal: AbortSignal;
}>): Layer.Layer<HttpClient.HttpClient> => {
  const permits = permitsFor(signal);

  return HttpClient.HttpClient.pipe(
    Effect.map((client) =>
      HttpClient.makeWith(
        (request) => permits.withPermits(1)(client.postprocess(request)),
        client.preprocess
      )
    ),
    HttpClient.layerMergedContext,
    Layer.provide(transport)
  );
};

const closedFailure = (): HttpClientError.HttpClientError =>
  new HttpClientError.HttpClientError({
    reason: new HttpClientError.TransportError({
      request: HttpClientRequest.get("https://browser-api.invalid"),
      description: "browser authentication lifetime ended",
    }),
  });

const lifetimeEnded = (
  signal: AbortSignal
): Effect.Effect<never, HttpClientError.HttpClientError> =>
  Effect.callback((resume) => {
    const ended = (): void => resume(Effect.fail(closedFailure()));

    if (signal.aborted) {
      ended();

      return;
    }

    signal.addEventListener("abort", ended, { once: true });

    return Effect.sync(() => signal.removeEventListener("abort", ended));
  });

const unauthorizedStatus = 401;

const acceptResponse =
  (
    lifetime: BrowserSessionLifetime
  ): ((
    response: HttpClientResponse.HttpClientResponse
  ) => Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError>) =>
  (response) => {
    if (lifetime.signal.aborted) {
      return Effect.fail(closedFailure());
    }

    if (response.status === unauthorizedStatus && lifetime.binding !== "none") {
      lifetime.recheck();
    }

    return Effect.succeed(response);
  };

export const bindBrowserSession = ({
  transport,
  lifetime,
}: Readonly<{
  transport: Layer.Layer<HttpClient.HttpClient>;
  lifetime: BrowserSessionLifetime;
}>): Layer.Layer<HttpClient.HttpClient> =>
  HttpClient.HttpClient.pipe(
    Effect.map((client) =>
      HttpClient.makeWith(
        (
          request: Effect.Effect<
            HttpClientRequest.HttpClientRequest,
            HttpClientError.HttpClientError
          >
        ) =>
          Effect.suspend(() => {
            if (lifetime.signal.aborted) {
              return Effect.fail(closedFailure());
            }

            return client
              .postprocess(request)
              .pipe(
                Effect.raceFirst(lifetimeEnded(lifetime.signal)),
                Effect.flatMap(acceptResponse(lifetime))
              );
          }),
        (request) =>
          client.preprocess(
            HttpClientRequest.setHeader(request, browserSessionBindingHeader, lifetime.binding)
          )
      )
    ),
    Layer.effect(HttpClient.HttpClient),
    Layer.provide(transport)
  );
