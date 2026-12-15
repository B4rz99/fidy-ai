import { Effect, Schema } from "effect";
import type { Miniflare } from "miniflare";
import { expect } from "vitest";
import { AuthenticatedAppPairing } from "~/browser-login/declarations";
import { StartedBrowserLoginPairing } from "~/browser-login/model.pure";
import { native } from "~/test-support/user-store.test-fixture";
import { ProviderBrowserProof } from "./declarations";

const okStatus = 200;

type Response = Awaited<ReturnType<Miniflare["dispatchFetch"]>>;

type AppPost = (path: string, body: unknown) => Effect.Effect<Response>;

const encodedPairing = Schema.encodeEffect(Schema.toCodecJson(StartedBrowserLoginPairing));

export const drained = (response: Response): Effect.Effect<ArrayBuffer> =>
  native(() => response.arrayBuffer());

type AppPairings = Readonly<{
  pair: Effect.Effect<
    Readonly<{ pairing: StartedBrowserLoginPairing; proof: typeof ProviderBrowserProof.Type }>,
    Schema.SchemaError
  >;
  redeem: (
    pairing: StartedBrowserLoginPairing
  ) => Effect.Effect<AuthenticatedAppPairing, Schema.SchemaError>;
}>;

export const appPairings = (post: AppPost): AppPairings => ({
  pair: Effect.gen(function* () {
    const started = yield* post("/app/pairings", {});
    expect(started.status).toBe(okStatus);

    const pairing = yield* Schema.decodeUnknownEffect(
      Schema.toCodecJson(StartedBrowserLoginPairing)
    )(yield* native(() => started.json()));

    const proof = yield* Schema.decodeUnknownEffect(ProviderBrowserProof)(
      yield* encodedPairing(pairing)
    );

    return { pairing, proof };
  }),
  redeem: Effect.fn(function* (pairing: StartedBrowserLoginPairing) {
    const redeemed = yield* post("/app/pairings/redeem", yield* encodedPairing(pairing));
    expect(redeemed.status).toBe(okStatus);
    expect(redeemed.headers.get("set-cookie")).toBeNull();

    return yield* Schema.decodeUnknownEffect(Schema.toCodecJson(AuthenticatedAppPairing))(
      yield* native(() => redeemed.json())
    );
  }),
});
