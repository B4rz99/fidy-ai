import { Effect, Option, Path, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const LocalServer = Schema.fromJsonString(
  Schema.Struct({
    api: Schema.String,
    fixtures: Schema.String,
    users: Schema.Struct({ alice: Schema.String, bob: Schema.String }),
  })
);

export type LocalServer = typeof LocalServer.Type;

export const localServer = Effect.gen(function* () {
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
