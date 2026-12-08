import type { StartedBrowserLoginPairing } from "@fidy/server/client";
import { Context, Effect, Layer, Schema } from "effect";
import { HttpClient, type HttpClientError, HttpClientRequest } from "effect/http";
import { SessionFailure } from "../session/contract";

const noContentStatus = 204;

export const FixtureName = Schema.NonEmptyString;

export type FixtureName = typeof FixtureName.Type;

export const postToFixture = ({
  client,
  url,
  body,
}: Readonly<{
  client: HttpClient.HttpClient;
  url: URL;
  body: unknown;
}>): Effect.Effect<boolean, HttpClientError.HttpClientError> =>
  HttpClientRequest.post(url).pipe(
    HttpClientRequest.bodyJsonUnsafe(body),
    client.execute,
    Effect.map((response) => response.status === noContentStatus)
  );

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
          postToFixture({
            client,
            url: new URL("/approve", fixtureOrigin),
            body: { publicCode, as: fixture },
          }).pipe(
            Effect.catchTag("HttpClientError", () =>
              Effect.fail(SessionFailure.make({ reason: "Unavailable" }))
            ),
            Effect.filterOrFail(
              (approved) => approved,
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
