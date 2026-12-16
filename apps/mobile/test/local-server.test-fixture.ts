import { BunServices } from "@effect/platform-bun";
import { Deferred, Effect, Exit, FileSystem, Option, Path, Schema, Scope, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import type { TestProject } from "vitest/node";
import { localServerVariable } from "./local-server";

const echo = (line: string): Effect.Effect<void> =>
  Effect.sync(() => process.stdout.write(line + "\n"));

const firstLineOf = <E>(
  output: Stream.Stream<Uint8Array, E>
): Effect.Effect<string, never, Scope.Scope> =>
  Effect.gen(function* () {
    const ready = yield* Deferred.make<string>();

    const publish = (line: string): Effect.Effect<void> =>
      Deferred.succeed(ready, line).pipe(
        Effect.flatMap((first) => (first ? Effect.void : echo(line)))
      );

    yield* output.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.runForEach(publish),
      Effect.ensuring(Deferred.succeed(ready, "")),
      Effect.forkScoped
    );

    return yield* Deferred.await(ready);
  });

const startLocalServer = Effect.fn(function* (address: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fs = yield* FileSystem.FileSystem;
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

  yield* fs.makeDirectory(path.dirname(address), { recursive: true });
  yield* fs.writeFileString(address, yield* firstLineOf(server.stdout));
  yield* Effect.addFinalizer(() => fs.remove(address, { force: true }).pipe(Effect.ignore));
});

export const setup = (project: TestProject): Promise<() => Promise<void>> => {
  const address = Schema.decodeUnknownOption(Schema.String)(
    project.config.env[localServerVariable]
  );

  if (Option.isNone(address)) {
    return Promise.reject(new Error(`The mobile test config must set ${localServerVariable}`));
  }

  const scope = Scope.makeUnsafe();

  return Effect.runPromise(
    startLocalServer(address.value).pipe(Scope.provide(scope), Effect.provide(BunServices.layer))
  ).then(() => () => Effect.runPromise(Scope.close(scope, Exit.void)));
};
