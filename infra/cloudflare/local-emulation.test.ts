import { SecureRandom } from "effect/crypto";
import { BunServices } from "@effect/platform-bun";
import { layer } from "@effect/vitest";
import { Clock, Data, Deferred, Effect, FileSystem, Layer, type Scope, Stream } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientError from "effect/http/HttpClientError";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import { ChildProcess } from "effect/process";
import { expect } from "vitest";
import { localCanonicalReadBearer } from "../../apps/server/src/runtime/runtime-contract";

const infrastructureRoot = new URL(".", import.meta.url).pathname;

const ingressOrigin = "http://127.0.0.1:8787";

const webOrigin = "http://127.0.0.1:5173";

const HTTP_OK = 200;

const seedAlchemyVersionCheck = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const checkedAt = yield* Clock.currentTimeMillis;

  yield* fs.makeDirectory(`${infrastructureRoot}.alchemy`, { recursive: true });
  yield* fs.writeFileString(
    `${infrastructureRoot}.alchemy/version-check.json`,
    `{"checkedAt":${checkedAt},"distTags":{}}`
  );
});

const ansiStyle = new RegExp(String.fromCodePoint(27) + "\\[[0-9;]*m", "gu");

class DevelopmentPlanFailed extends Data.TaggedError("DevelopmentPlanFailed") {}

class UnexpectedHttpStatus extends Data.TaggedError("UnexpectedHttpStatus")<{
  readonly actual: number;
  readonly url: string;
}> {}

const fetchOk = (
  url: string
): Effect.Effect<
  HttpClientResponse.HttpClientResponse,
  HttpClientError.HttpClientError | UnexpectedHttpStatus,
  HttpClient.HttpClient
> =>
  HttpClient.get(url).pipe(
    Effect.filterOrFail(
      (response) => response.status === HTTP_OK,
      (response) => new UnexpectedHttpStatus({ actual: response.status, url })
    )
  );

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

const watchReadiness = <E>(
  output: Stream.Stream<Uint8Array, E>
): Effect.Effect<Readiness, never, Scope.Scope> =>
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

    return readiness;
  });

const LocalEmulationServices = Layer.mergeAll(
  Layer.mergeAll(BunServices.layer, SecureRandom.layerWebCrypto),
  FetchHttpClient.layer
);

layer(LocalEmulationServices, {
  excludeTestServices: true,
  timeout: "30 seconds",
})("Alchemy local emulation", (it) => {
  it.effect("serves the browser through the real ingress-to-Core service binding", () =>
    Effect.gen(function* () {
      const crypto = yield* SecureRandom.SecureRandom;
      const stageId = yield* crypto.uuidV4();
      yield* seedAlchemyVersionCheck;

      const developmentProcess = yield* ChildProcess.make("bun", ["run", "dev"], {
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

      yield* Effect.addFinalizer(() =>
        developmentProcess.kill({ killSignal: "SIGINT" }).pipe(Effect.ignore)
      );

      const readiness = yield* watchReadiness(developmentProcess.all);
      yield* Deferred.await(readiness.plan);
      yield* Deferred.await(readiness.ingress);

      const healthResponse = yield* fetchOk(`${ingressOrigin}/health`);
      expect(yield* healthResponse.json).toEqual({
        contractDigest: "0000000000000000000000000000000000000000000000000000000000000000",
        gitRevision: "0000000000000000000000000000000000000000",
        status: "available",
      });

      const categoriesUrl = `${ingressOrigin}/categories`;

      const categoriesResponse = yield* HttpClient.get(categoriesUrl, {
        headers: { authorization: `Bearer ${localCanonicalReadBearer}` },
      });

      expect(categoriesResponse.status).toBe(401);
      expect(yield* categoriesResponse.json).toEqual({
        error: {
          code: "unauthenticated",
          message: "Present a currently authorized credential and retry.",
        },
        next: [],
      });

      yield* Deferred.await(readiness.web);
      const browserModule = yield* fetchOk(`${webOrigin}/src/app/application.tsx`);
      expect(yield* browserModule.text).toContain(ingressOrigin);
    })
  );
});
