import { BunServices } from "@effect/platform-bun";
import { beforeEach } from "@effect/vitest";
import { Context, Effect, Layer, Option, Path, Schema, type Scope, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const LocalServerAddress = Schema.fromJsonString(
  Schema.Struct({
    api: Schema.String,
    fixtures: Schema.String,
    users: Schema.Struct({ alice: Schema.String, bob: Schema.String }),
  })
);

export type LocalServer = typeof LocalServerAddress.Type;

const fixtureHookTimeoutMilliseconds = 60_000;

const server = Effect.acquireRelease(
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const path = yield* Path.Path;
    const root = path.resolve(import.meta.dirname, "../../..");

    const child = yield* spawner.spawn(
      ChildProcess.make(process.execPath, ["scripts/dev-app-api.ts"], {
        cwd: root,
        env: { FIDY_APP_API_PORT: "0", FIDY_APP_FIXTURE_PORT: "0" },
        extendEnv: true,
        forceKillAfter: "5 seconds",
        stderr: "inherit",
      })
    );

    const ready = yield* child.stdout.pipe(Stream.decodeText(), Stream.splitLines, Stream.runHead);

    return {
      child,
      address: yield* ready.pipe(
        Option.getOrElse(() => ""),
        Schema.decodeEffect(LocalServerAddress)
      ),
    };
  }),
  ({ child }) =>
    child
      .kill({ killSignal: "SIGINT" })
      .pipe(Effect.ignore, Effect.ensuring(Effect.sync(() => (current = Option.none()))))
);

class LocalServerService extends Context.Service<LocalServerService, LocalServer>()(
  "@fidy/mobile/test/local-server/LocalServerService"
) {
  static readonly make = server.pipe(Effect.map(({ address }) => address));
  static readonly layer = Layer.effect(this, this.make);
}

let current: Option.Option<LocalServer> = Option.none();

const localServerLayer = LocalServerService.layer.pipe(Layer.provideMerge(BunServices.layer));

export const useLocalServer = (): void => {
  beforeEach(
    () =>
      Effect.gen(function* () {
        const context = yield* Layer.build(localServerLayer);
        current = context.pipe(Context.get(LocalServerService), Option.some);
      }),
    fixtureHookTimeoutMilliseconds
  );
};

export const localServer = Effect.suspend(() =>
  Option.match(current, {
    onNone: () => Effect.die(new Error("The local server fixture did not start")),
    onSome: (value) => Effect.succeed(value),
  })
);

export const perTestFixture = <A, E>(
  setup: Effect.Effect<A, E, Scope.Scope>
): Effect.Effect<A, E> => {
  let value = Option.none<A>();

  beforeEach(
    () =>
      Effect.gen(function* () {
        value = Option.none();
        value = Option.some(yield* setup);
      }),
    fixtureHookTimeoutMilliseconds
  );

  return Effect.suspend(() =>
    Option.match(value, {
      onNone: () => Effect.die(new Error("The per-test fixture did not start")),
      onSome: (currentValue) => Effect.succeed(currentValue),
    })
  );
};
