import { BunServices } from "@effect/platform-bun";
import { Clock, Data, Deferred, Effect, Exit, FileSystem, Layer, Scope, Stream } from "effect";
import { SecureRandom } from "effect/crypto";
import { ChildProcess } from "effect/process";

export const ingressOrigin = "http://127.0.0.1:8787";

export const webOrigin = "http://127.0.0.1:5173";

export const browserModulePath = "/src/app/application.tsx";

const infrastructureRoot = new URL(".", import.meta.url).pathname;

const escapeCodePoint = 27;

const ansiStyle = new RegExp(String.fromCodePoint(escapeCodePoint) + "\\[[0-9;]*m", "gu");

class DevelopmentPlanFailed extends Data.TaggedError("DevelopmentPlanFailed") {}

type Readiness = Readonly<{
  plan: Deferred.Deferred<void, DevelopmentPlanFailed>;
  ingress: Deferred.Deferred<void, DevelopmentPlanFailed>;
  web: Deferred.Deferred<void, DevelopmentPlanFailed>;
}>;

const signals = (readiness: Readiness): ReadonlyArray<readonly [RegExp, Readiness["plan"]]> => [
  [/\bDone: \d+ succeeded/u, readiness.plan],
  [/\[Ingress\] ready at /u, readiness.ingress],
  [/\[Web\] ready at /u, readiness.web],
];

const reportPlanLine = (readiness: Readiness, line: string): Effect.Effect<void> =>
  Effect.gen(function* () {
    yield* Effect.sync(() => process.stdout.write(line + "\n"));
    const plain = line.replaceAll(ansiStyle, "");

    yield* Effect.forEach(
      signals(readiness).filter(([pattern]) => pattern.test(plain)),
      ([, signal]) => Deferred.succeed(signal, undefined),
      { discard: true }
    );

    if (/\bFailed: /u.test(plain)) {
      yield* Deferred.fail(readiness.plan, new DevelopmentPlanFailed());
    }
  });

const failAll = (readiness: Readiness): Effect.Effect<void> =>
  Effect.forEach(
    [readiness.plan, readiness.ingress, readiness.web],
    (signal) => Deferred.fail(signal, new DevelopmentPlanFailed()),
    { discard: true }
  );

const awaitReadiness = <E>(
  output: Stream.Stream<Uint8Array, E>
): Effect.Effect<void, DevelopmentPlanFailed, Scope.Scope> =>
  Effect.gen(function* () {
    const readiness = {
      plan: yield* Deferred.make<void, DevelopmentPlanFailed>(),
      ingress: yield* Deferred.make<void, DevelopmentPlanFailed>(),
      web: yield* Deferred.make<void, DevelopmentPlanFailed>(),
    };

    yield* output.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.runForEach((line) => reportPlanLine(readiness, line)),
      Effect.ensuring(failAll(readiness)),
      Effect.forkScoped
    );

    yield* Deferred.await(readiness.plan);
    yield* Deferred.await(readiness.ingress);
    yield* Deferred.await(readiness.web);
  });

const seedAlchemyVersionCheck = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const checkedAt = yield* Clock.currentTimeMillis;

  yield* fs.makeDirectory(`${infrastructureRoot}.alchemy`, { recursive: true });
  yield* fs.writeFileString(
    `${infrastructureRoot}.alchemy/version-check.json`,
    `{"checkedAt":${checkedAt},"distTags":{}}`
  );
});

const startLocalEmulation = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const stageId = yield* random.uuidV4();
  yield* seedAlchemyVersionCheck;

  const development = yield* ChildProcess.make("bun", ["run", "dev"], {
    cwd: infrastructureRoot,
    env: {
      ...Bun.env,
      ALCHEMY_STAGE: `test-${stageId}`,
      CLOUDFLARE_ACCOUNT_ID: "00000000000000000000000000000000",
      CLOUDFLARE_API_TOKEN: "local-development-placeholder",
    },
    forceKillAfter: "1 second",
    stderr: "pipe",
    stdin: "ignore",
    stdout: "pipe",
  });

  yield* Effect.addFinalizer(() => development.kill({ killSignal: "SIGINT" }).pipe(Effect.ignore));

  yield* awaitReadiness(development.all);
});

const services = Layer.mergeAll(
  BunServices.layer,
  SecureRandom.layerWebCrypto
);

export const setup = (): Promise<() => Promise<void>> => {
  const scope = Scope.makeUnsafe();

  return Effect.runPromise(
    startLocalEmulation.pipe(Scope.provide(scope), Effect.provide(services))
  ).then(() => () => Effect.runPromise(Scope.close(scope, Exit.void)));
};
