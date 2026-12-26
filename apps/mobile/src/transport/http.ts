import { Context, Effect, Layer, Option, type Redacted, Schema, Stream } from "effect";
import {
  FetchHttpClient,
  Headers,
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";

export const requestDeadline = "15 seconds";

const maximumResponseBytes = 1_048_576;

const switchingProtocols = 101;

const noContent = 204;

const resetContent = 205;

const notModified = 304;

const bodilessStatuses = new Set([switchingProtocols, noContent, resetContent, notModified]);

export const fetchHttpClient = (
  fetch: typeof globalThis.fetch
): Layer.Layer<HttpClient.HttpClient> =>
  FetchHttpClient.layer.pipe(
    Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch)),
    Layer.provide(
      Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual", credentials: "omit" })
    )
  );

export class BearerSource extends Context.Service<
  BearerSource,
  { readonly read: Effect.Effect<Option.Option<Redacted.Redacted<string>>> }
>()("@fidy/mobile/transport/http/BearerSource") {}

export class BearerMissing extends Schema.TaggedError<
  BearerMissing,
  { readonly brand: unique symbol }
>()("BearerMissing", {}) {}

const refused = (
  request: HttpClientRequest.HttpClientRequest,
  description: string
): HttpClientError.HttpClientError =>
  new HttpClientError.HttpClientError({
    reason: new HttpClientError.TransportError({ request, description }),
  });

type Received = Readonly<{ chunks: Array<Uint8Array>; length: number }>;

const joined = ({ chunks, length }: Received): Uint8Array<ArrayBuffer> => {
  const bytes = new Uint8Array(length);

  chunks.reduce((offset, chunk) => {
    bytes.set(chunk, offset);

    return offset + chunk.byteLength;
  }, 0);

  return bytes;
};

const streamedBytes = (
  request: HttpClientRequest.HttpClientRequest,
  response: HttpClientResponse.HttpClientResponse
): Effect.Effect<Uint8Array<ArrayBuffer>, HttpClientError.HttpClientError> =>
  Stream.runFoldEffect(
    response.stream,
    (): Received => ({ chunks: [], length: 0 }),
    (received, chunk) => {
      if (received.length + chunk.byteLength > maximumResponseBytes) {
        return Effect.fail(refused(request, "response body too large"));
      }

      received.chunks.push(chunk);

      return Effect.succeed({
        chunks: received.chunks,
        length: received.length + chunk.byteLength,
      });
    }
  ).pipe(Effect.map(joined));

const utf8Encoder = new TextEncoder();

const bufferedText = (
  request: HttpClientRequest.HttpClientRequest,
  response: HttpClientResponse.HttpClientResponse
): Effect.Effect<string, HttpClientError.HttpClientError> =>
  response.text.pipe(
    Effect.filterOrFail(
      (text) => utf8Encoder.encode(text).byteLength <= maximumResponseBytes,
      () => refused(request, "response body too large")
    )
  );

const declaredLength = (response: HttpClientResponse.HttpClientResponse): Option.Option<number> =>
  Option.flatMap(Headers.get(response.headers, "content-length"), decodeLength);

const decodeLength = Schema.decodeUnknownOption(Schema.FiniteFromString);

const boundedBody = Effect.fnUntraced(function* (
  request: HttpClientRequest.HttpClientRequest,
  response: HttpClientResponse.HttpClientResponse
) {
  if (bodilessStatuses.has(response.status)) {
    return HttpClientResponse.fromWeb(
      request,
      new Response(null, { status: response.status, headers: response.headers })
    );
  }

  if (
    response.pipe(
      declaredLength,
      Option.exists((length) => length > maximumResponseBytes)
    )
  ) {
    return yield* refused(request, "response body too large");
  }

  const streams = response.pipe(
    HttpClientResponse.toWeb,
    Option.flatMapNullishOr((source) => source.body),
    Option.isSome
  );

  const body = yield* streams ? streamedBytes(request, response) : bufferedText(request, response);

  return HttpClientResponse.fromWeb(
    request,
    new Response(body, { status: response.status, headers: response.headers })
  );
});

const bounded = (client: HttpClient.HttpClient): HttpClient.HttpClient =>
  HttpClient.transform(client, (response, request) =>
    response.pipe(
      Effect.flatMap((received) => boundedBody(request, received)),
      Effect.timeoutOrElse({
        duration: requestDeadline,
        orElse: () => Effect.fail(refused(request, "request deadline exceeded")),
      })
    )
  );

export const RetryKey = Context.Reference<Option.Option<string>>(
  "@fidy/mobile/transport/http/RetryKey",
  { defaultValue: Option.none }
);

export class BearerTransport extends Context.Service<
  BearerTransport,
  {
    readonly anonymous: HttpClient.HttpClient;
    readonly client: HttpClient.HttpClient.With<BearerMissing | HttpClientError.HttpClientError>;
  }
>()("@fidy/mobile/transport/http/BearerTransport") {
  static readonly make = Effect.gen(function* () {
    const source = yield* BearerSource;
    const anonymous = bounded(yield* HttpClient.HttpClient);

    const authorize = (
      request: HttpClientRequest.HttpClientRequest
    ): Effect.Effect<HttpClientRequest.HttpClientRequest, BearerMissing> =>
      Effect.flatMap(source.read, (stored) =>
        Option.match(stored, {
          onNone: () => Effect.fail(BearerMissing.make({})),
          onSome: (bearer) => request.pipe(HttpClientRequest.bearerToken(bearer), Effect.succeed),
        })
      );

    const identify = (
      request: HttpClientRequest.HttpClientRequest
    ): Effect.Effect<HttpClientRequest.HttpClientRequest> =>
      Effect.map(
        RetryKey,
        Option.match({
          onNone: () => request,
          onSome: (key) => HttpClientRequest.setHeader(request, "Fidy-Retry-Key", key),
        })
      );

    return BearerTransport.of({
      anonymous,
      client: anonymous.pipe(
        HttpClient.mapRequestEffect(authorize),
        HttpClient.mapRequestEffect(identify)
      ),
    });
  });

  static readonly layer = Layer.effect(this, this.make);
}
