import { Context, Effect, Layer, Option, Predicate, Redacted } from "effect";
import { HttpClient } from "effect/http";
import { failureDiagnostic } from "@/transport/diagnostics";
import {
  type AppleOutcome,
  AppleSignIn,
  AppleSigned,
  NativeActionFailed,
  type ProviderSheet,
  SheetDismissed,
  type SheetOutcome,
} from "@/features/authentication/contract";
import type { FixtureName } from "./login-approval.fixture";

const dismissedIdentity = "dismiss";

const developmentFixturePort = "4177";

const identityTokenParameter = "identity_token";

export const developmentFixtureOrigin = (host: string): string =>
  `http://${host}:${developmentFixturePort}`;

const fixturePage = (fixtureOrigin: string, nonce: string): URL => {
  const url = new URL("/providers/apple", fixtureOrigin);

  url.searchParams.set("nonce", nonce);

  return url;
};

const fixtureApproval = (fixtureOrigin: string, nonce: string, identity: FixtureName): URL => {
  const url = new URL("/providers/apple/approve", fixtureOrigin);

  url.searchParams.set("nonce", nonce);
  url.searchParams.set("as", identity);

  return url;
};

const identityTokenOf = Option.liftThrowable((url: string) =>
  new URL(url).searchParams.get(identityTokenParameter)
);

const appleOutcome = (returned: string): AppleOutcome =>
  identityTokenOf(returned).pipe(
    Option.flatMap(Option.fromNullishOr),
    Option.match({
      onNone: () => SheetDismissed.make({}),
      onSome: (token) => AppleSigned.make({ identityToken: Redacted.make(token) }),
    })
  );

const failed = (cause: unknown): Effect.Effect<never, NativeActionFailed> =>
  Effect.logWarning("The fixture Apple sign-in failed", failureDiagnostic(cause)).pipe(
    Effect.andThen(Effect.fail(NativeActionFailed.make({})))
  );

export const appleThroughSheet = ({
  sheet,
  fixtureOrigin,
}: Readonly<{ sheet: ProviderSheet["Service"]; fixtureOrigin: string }>): AppleSignIn["Service"] =>
  AppleSignIn.of({
    signIn: (nonce) =>
      sheet
        .open(fixturePage(fixtureOrigin, nonce).href)
        .pipe(
          Effect.map((outcome: SheetOutcome) =>
            Predicate.isTagged(outcome, "Returned") ? appleOutcome(outcome.url) : outcome
          )
        ),
  });

const fixtureApple =
  (client: HttpClient.HttpClient, fixtureOrigin: string) =>
  (identity: FixtureName): AppleSignIn["Service"] =>
    AppleSignIn.of({
      signIn: (nonce) =>
        identity === dismissedIdentity
          ? Effect.succeed(SheetDismissed.make({}))
          : client.get(fixtureApproval(fixtureOrigin, nonce, identity)).pipe(
              Effect.map((response) => appleOutcome(response.headers["location"] ?? "")),
              Effect.catch(failed)
            ),
    });

export class AppleSignIns extends Context.Service<
  AppleSignIns,
  { readonly as: (identity: FixtureName) => AppleSignIn["Service"] }
>()("@fidy/mobile/commands/apple-sign-in.fixture/AppleSignIns") {
  static readonly make = (
    fixtureOrigin: string
  ): Effect.Effect<AppleSignIns["Service"], never, HttpClient.HttpClient> =>
    HttpClient.HttpClient.pipe(
      Effect.service,
      Effect.map((client) => AppleSignIns.of({ as: fixtureApple(client, fixtureOrigin) }))
    );

  static readonly layer = (
    fixtureOrigin: string
  ): Layer.Layer<AppleSignIns, never, HttpClient.HttpClient> =>
    Layer.effect(this, this.make(fixtureOrigin));
}
