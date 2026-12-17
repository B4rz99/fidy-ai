import { Config, Effect, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

export const localServerVariable = "FIDY_MOBILE_LOCAL_SERVER";

const LocalServer = Schema.Struct({
  api: Schema.String,
  fixtures: Schema.String,
  users: Schema.Struct({ alice: Schema.String, bob: Schema.String }),
});

const RunServer = Schema.fromJsonString(Schema.Struct({ fixtures: Schema.String }));

export type LocalServer = typeof LocalServer.Type;

const runServer = Effect.gen(function* () {
  const address = yield* Config.String(localServerVariable);
  const published = yield* Effect.tryPromise(() => Bun.file(address).text());

  return yield* Schema.decodeEffect(RunServer)(published);
});

export const localServer = Effect.gen(function* () {
  const { fixtures } = yield* runServer;
  const client = yield* HttpClient.HttpClient;

  const response = yield* client
    .post(new URL("/worlds", fixtures))
    .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));

  return yield* HttpClientResponse.schemaBodyJson(LocalServer)(response);
}).pipe(Effect.orDie);
