import { Context, Effect, Layer, Option, Path, Schema, Stream } from "effect";
import { HttpBody, HttpClient } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const LocalServer = Schema.fromJsonString(
  Schema.Struct({
    api: Schema.String,
    fixtures: Schema.String,
    users: Schema.Struct({ alice: Schema.String, bob: Schema.String }),
  })
);

export type LocalServer = typeof LocalServer.Type;

const resetStatus = 204;

const start = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const path = yield* Path.Path;
  const root = path.resolve(import.meta.dirname, "../../..");

  const server = yield* spawner.spawn(
    ChildProcess.make(process.execPath, ["scripts/dev-app-api.ts"], {
      cwd: root,
      env: { FIDY_APP_API_PORT: "0", FIDY_APP_FIXTURE_PORT: "0" },
      extendEnv: true,
      forceKillAfter: "5 seconds",
      stderr: "inherit",
    })
  );

  const ready = yield* server.stdout.pipe(Stream.decodeText(), Stream.splitLines, Stream.runHead);

  return yield* ready.pipe(
    Option.getOrElse(() => ""),
    Schema.decodeEffect(LocalServer)
  );
});

export class LocalServerProcess extends Context.Service<LocalServerProcess, LocalServer>()(
  "@fidy/mobile/test/local-server/LocalServerProcess",
  { make: start }
) {
  static readonly layer = Layer.effect(this, this.make);
}

export const localServer = Effect.gen(function* () {
  const server = yield* LocalServerProcess;
  const client = yield* HttpClient.HttpClient;

  const response = yield* client.post(new URL("/reset", server.fixtures), {
    body: HttpBody.jsonUnsafe({}),
  });

  return response.status === resetStatus
    ? server
    : yield* Effect.die(`The fixture server did not reset: ${response.status}`);
});
