import { Context, Effect, Layer, Option } from "effect";
import { HttpClient, type HttpClientError, HttpClientRequest } from "effect/http";
import { SessionFailure } from "../session/contract";
import { SecureStorage } from "../session/secure-storage";

export class BearerTransport extends Context.Service<
  BearerTransport,
  { readonly client: HttpClient.HttpClient.With<SessionFailure | HttpClientError.HttpClientError> }
>()("@fidy/mobile/transport/http/BearerTransport") {
  static readonly make = Effect.gen(function* () {
    const storage = yield* SecureStorage;
    const client = yield* HttpClient.HttpClient;

    const authorize = (
      request: HttpClientRequest.HttpClientRequest
    ): Effect.Effect<HttpClientRequest.HttpClientRequest, SessionFailure> =>
      Effect.flatMap(storage.read, (stored) =>
        Option.match(stored, {
          onNone: () => Effect.fail(SessionFailure.make({ reason: "SignedOut" })),
          onSome: (bearer) => Effect.succeed(HttpClientRequest.bearerToken(request, bearer)),
        })
      );

    return BearerTransport.of({ client: HttpClient.mapRequestEffect(client, authorize) });
  });

  static readonly layer = Layer.effect(this, this.make);
}
