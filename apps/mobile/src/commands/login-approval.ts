import type { StartedBrowserLoginPairing } from "@fidy/server/client";
import { Context, Effect, Layer, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { SessionFailure } from "../session/contract";

const noContentStatus = 204;

export const FixtureName = Schema.NonEmptyString;

export type FixtureName = typeof FixtureName.Type;

export class LoginApproval extends Context.Service<
  LoginApproval,
  {
    readonly approve: (
      publicCode: StartedBrowserLoginPairing["publicCode"],
      fixture: FixtureName
    ) => Effect.Effect<void, SessionFailure>;
  }
>()("@fidy/mobile/commands/login-approval/LoginApproval") {
  static readonly make = (
    fixtureOrigin: string
  ): Effect.Effect<LoginApproval["Service"], never, HttpClient.HttpClient> =>
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;

      return LoginApproval.of({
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
            Effect.withSpan("LoginApproval.approve")
          ),
      });
    });

  static readonly layer = (
    fixtureOrigin: string
  ): Layer.Layer<LoginApproval, never, HttpClient.HttpClient> =>
    Layer.effect(this, this.make(fixtureOrigin));
}
