import { SecureRandom } from "effect/crypto";
import { BunServices } from "@effect/platform-bun";
import { layer } from "@effect/vitest";
import { Data, Effect, Layer, Schedule } from "effect";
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

const HTTP_SERVICE_UNAVAILABLE = 503;

class UnexpectedHttpStatus extends Data.TaggedError("UnexpectedHttpStatus")<{
  readonly actual: number;
  readonly url: string;
}> {}

const fetchWhenReady = (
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
    ),
    Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 80 })
  );

const LocalEmulationServices = Layer.mergeAll(
  Layer.mergeAll(BunServices.layer, SecureRandom.layerWebCrypto),
  FetchHttpClient.layer
);

const LocalEmulationFixture = Layer.effectDiscard(
  Effect.gen(function* () {
    const crypto = yield* SecureRandom.SecureRandom;
    const stageId = yield* crypto.uuidV4();

    const developmentProcess = yield* ChildProcess.make("bun", ["run", "dev"], {
      cwd: infrastructureRoot,
      env: {
        ...Bun.env,
        ALCHEMY_STAGE: `test-${stageId}`,
        CLOUDFLARE_ACCOUNT_ID: "00000000000000000000000000000000",
        CLOUDFLARE_API_TOKEN: "local-development-placeholder",
      },
      forceKillAfter: "1 second",
      stderr: "inherit",
      stdin: "ignore",
      stdout: "inherit",
    });

    yield* Effect.addFinalizer(() =>
      developmentProcess.kill({ killSignal: "SIGINT" }).pipe(Effect.ignore)
    );

    yield* fetchWhenReady(`${ingressOrigin}/health`);
  })
);

const LocalEmulation = LocalEmulationFixture.pipe(Layer.provideMerge(LocalEmulationServices));

layer(LocalEmulation, {
  excludeTestServices: true,
  timeout: "30 seconds",
})("Alchemy local emulation", (it) => {
  it.effect("serves the browser through the real ingress-to-Core service binding", () =>
    Effect.gen(function* () {
      const healthResponse = yield* fetchWhenReady(`${ingressOrigin}/health`);
      expect(yield* healthResponse.json).toEqual({
        contractDigest: "0000000000000000000000000000000000000000000000000000000000000000",
        gitRevision: "0000000000000000000000000000000000000000",
        status: "available",
      });

      const categoriesUrl = `${ingressOrigin}/categories`;

      const categoriesResponse = yield* HttpClient.get(categoriesUrl, {
        headers: { authorization: `Bearer ${localCanonicalReadBearer}` },
      }).pipe(
        Effect.filterOrFail(
          (response) => response.status !== HTTP_SERVICE_UNAVAILABLE,
          (response) => new UnexpectedHttpStatus({ actual: response.status, url: categoriesUrl })
        ),
        Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 40 })
      );

      expect(categoriesResponse.status).toBe(401);
      expect(yield* categoriesResponse.json).toEqual({
        error: {
          code: "unauthenticated",
          message: "Present a currently authorized credential and retry.",
        },
        next: [],
      });

      const browserModule = yield* fetchWhenReady(`${webOrigin}/src/app/application.tsx`);
      expect(yield* browserModule.text).toContain(ingressOrigin);
    })
  );
});
