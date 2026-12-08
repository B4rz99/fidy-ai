import { Context, Effect, Layer, Option, type Redacted, Schema, Stream } from "effect";
import { HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http";

const requestDeadline = "15 seconds";

const maximumResponseBytes = 1_048_576;

const switchingProtocols = 101;

const noContent = 204;

const resetContent = 205;

const notModified = 304;

const bodilessStatuses = new Set([switchingProtocols, noContent, resetContent, notModified]);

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

  const chunks: Array<Uint8Array<ArrayBuffer>> = [];
  let received = 0;

  yield* Stream.runForEach(response.stream, (chunk) => {
    received += chunk.byteLength;

    if (received > maximumResponseBytes) {
      return Effect.fail(refused(request, "response body too large"));
    }

    chunks.push(new Uint8Array(chunk));

    return Effect.void;
  });

  return HttpClientResponse.fromWeb(
    request,
    new Response(new Blob(chunks), { status: response.status, headers: response.headers })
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
          onSome: (bearer) => Effect.succeed(HttpClientRequest.bearerToken(request, bearer)),
        })
      );

    return BearerTransport.of({
      anonymous,
      client: HttpClient.mapRequestEffect(anonymous, authorize),
    });
  });

  static readonly layer = Layer.effect(this, this.make);
}
