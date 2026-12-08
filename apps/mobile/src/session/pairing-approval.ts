import { Context, Effect, Layer } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { type FixtureName, SessionFailure } from "./contract";

const noContentStatus = 204;

export class PairingApproval extends Context.Service<
  PairingApproval,
  {
    readonly approve: (
      publicCode: string,
      fixture: FixtureName
    ) => Effect.Effect<void, SessionFailure>;
  }
>()("@fidy/mobile/session/pairing-approval/PairingApproval") {
  static readonly makeFixture = (
    fixtureOrigin: string
  ): Effect.Effect<PairingApproval["Service"], never, HttpClient.HttpClient> =>
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;

      return PairingApproval.of({
        approve: (publicCode, fixture) =>
          HttpClientRequest.post(new URL("/approve", fixtureOrigin)).pipe(
            HttpClientRequest.bodyJsonUnsafe({ publicCode, as: fixture }),
            client.execute,
            Effect.catchTag("HttpClientError", () =>
              Effect.fail(SessionFailure.make({ reason: "Unavailable" }))
            ),
            Effect.filterOrFail(
              (response) => response.status === noContentStatus,
              () => SessionFailure.make({ reason: "ApprovalRefused" })
            ),
            Effect.asVoid
          ),
      });
    });

  static readonly fixture = (
    fixtureOrigin: string
  ): Layer.Layer<PairingApproval, never, HttpClient.HttpClient> =>
    Layer.effect(this, this.makeFixture(fixtureOrigin));
}
