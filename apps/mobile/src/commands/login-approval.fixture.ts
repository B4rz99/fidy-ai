import type { StartedBrowserLoginPairing } from "@fidy/server/client";
import { Context, Effect, Layer, Schema } from "effect";
import { HttpClient, type HttpClientError, HttpClientRequest } from "effect/http";
import { SessionFailure } from "@/session/contract";

const noContentStatus = 204;

export const FixtureName = Schema.NonEmptyString;

export type FixtureName = typeof FixtureName.Type;

export const dismissedIdentity: FixtureName = "dismiss";

export class FixtureRefused extends Schema.TaggedError<
  FixtureRefused,
  { readonly brand: unique symbol }
>()("FixtureRefused", { status: Schema.Int }) {}

export const postToFixture = ({
  client,
  url,
  body,
}: Readonly<{
  client: HttpClient.HttpClient;
  url: URL;
  body: unknown;
}>): Effect.Effect<void, HttpClientError.HttpClientError | FixtureRefused> =>
  HttpClientRequest.post(url).pipe(
    HttpClientRequest.bodyJsonUnsafe(body),
    client.execute,
    Effect.flatMap((response) =>
      response.status === noContentStatus
        ? Effect.void
        : Effect.fail(FixtureRefused.make({ status: response.status }))
    )
  );

export class LoginApproval extends Context.Service<
  LoginApproval,
  {
    readonly approve: (
      publicCode: StartedBrowserLoginPairing["publicCode"],
      fixture: FixtureName
    ) => Effect.Effect<void, SessionFailure>;
  }
>()("@fidy/mobile/commands/login-approval.fixture/LoginApproval") {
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
            Effect.catchTags({
              HttpClientError: () => Effect.fail(SessionFailure.make({ reason: "Unavailable" })),
              FixtureRefused: () => Effect.fail(SessionFailure.make({ reason: "ApprovalRefused" })),
            }),
            Effect.withSpan("LoginApproval.approve")
          ),
      });
    });

  static readonly layer = (
    fixtureOrigin: string
  ): Layer.Layer<LoginApproval, never, HttpClient.HttpClient> =>
    Layer.effect(this, this.make(fixtureOrigin));
}
