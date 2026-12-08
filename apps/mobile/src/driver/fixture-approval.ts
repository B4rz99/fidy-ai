import type { StartedBrowserLoginPairing } from "@fidy/server/client";
import { Context, Effect, Layer, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { SessionFailure } from "../session/contract";

const noContentStatus = 204;

export const FixtureName = Schema.Literals(["alice", "bob"]);

export type FixtureName = typeof FixtureName.Type;

export class FixtureApproval extends Context.Service<
  FixtureApproval,
  {
    readonly approve: (
      publicCode: StartedBrowserLoginPairing["publicCode"],
      fixture: FixtureName
    ) => Effect.Effect<void, SessionFailure>;
  }
>()("@fidy/mobile/driver/fixture-approval/FixtureApproval") {
  static readonly make = (
    fixtureOrigin: string
  ): Effect.Effect<FixtureApproval["Service"], never, HttpClient.HttpClient> =>
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;

      return FixtureApproval.of({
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
            Effect.asVoid,
            Effect.withSpan("FixtureApproval.approve")
          ),
      });
    });

  static readonly layer = (
    fixtureOrigin: string
  ): Layer.Layer<FixtureApproval, never, HttpClient.HttpClient> =>
    Layer.effect(this, this.make(fixtureOrigin));
}
