import { layer } from "@effect/vitest";
import { Effect } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import { expect } from "vitest";
import { localCanonicalReadBearer } from "../../apps/server/src/runtime/runtime-contract";
import { browserModulePath, ingressOrigin, webOrigin } from "./local-emulation.test-fixture";

layer(FetchHttpClient.layer, { excludeTestServices: true })("Alchemy local emulation", (it) => {
  it.effect("serves the browser through the real ingress-to-Core service binding", () =>
    Effect.gen(function* () {
      const healthResponse = yield* HttpClient.get(`${ingressOrigin}/health`);
      expect(healthResponse.status).toBe(200);
      expect(yield* healthResponse.json).toEqual({
        contractDigest: "0000000000000000000000000000000000000000000000000000000000000000",
        gitRevision: "0000000000000000000000000000000000000000",
        status: "available",
      });

      const categoriesResponse = yield* HttpClient.get(`${ingressOrigin}/categories`, {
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

      const browserModule = yield* HttpClient.get(`${webOrigin}${browserModulePath}`);
      expect(browserModule.status).toBe(200);
      expect(yield* browserModule.text).toContain(ingressOrigin);
    })
  );
});
