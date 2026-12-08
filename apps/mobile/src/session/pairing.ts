import {
  type AppLoginApi,
  BrowserLoginPairingInvalidApi,
  BrowserLoginPollingRateLimitedApi,
  PendingBrowserLoginPairing,
  type StartedBrowserLoginPairing,
} from "@fidy/server/client";
import { Data, DateTime, Duration, Effect, Redacted, Schema } from "effect";
import type { HttpApiClient } from "effect/http-api";
import { SessionFailure } from "./contract";
import type { StoredBearer } from "./secure-storage";
import { failureDiagnostic } from "../transport/diagnostics";

export type AppLoginClient = HttpApiClient.ForApi<typeof AppLoginApi>;

type Redemption = Data.TaggedEnum<{
  Redeemed: { readonly bearer: StoredBearer };
  Pending: { readonly retryAfter: Duration.Duration };
}>;

const Redemption = Data.taggedEnum<Redemption>();

const redeemOnce = (
  client: AppLoginClient,
  started: StartedBrowserLoginPairing
): Effect.Effect<Redemption, SessionFailure> =>
  client.appLogin
    .redeemPairing({
      payload: {
        pairingId: started.pairingId,
        privateVerifier: Redacted.value(started.privateVerifier),
      },
    })
    .pipe(
      Effect.map((redeemed) =>
        Schema.is(PendingBrowserLoginPairing)(redeemed)
          ? Redemption.Pending({ retryAfter: Duration.seconds(redeemed.pollingIntervalSeconds) })
          : Redemption.Redeemed({ bearer: redeemed.session })
      ),
      Effect.catchIf(Schema.is(BrowserLoginPollingRateLimitedApi), (limited) =>
        Effect.succeed(
          Redemption.Pending({ retryAfter: Duration.seconds(limited.error.retryAfterSeconds) })
        )
      ),
      Effect.tapError((failure) =>
        Effect.logWarning("The app pairing was not redeemed", failureDiagnostic(failure))
      ),
      Effect.mapError((failure) =>
        SessionFailure.make({
          reason: Schema.is(BrowserLoginPairingInvalidApi)(failure)
            ? "PairingRefused"
            : "Unavailable",
        })
      )
    );

export const redeemApprovedPairing = ({
  client,
  started,
}: Readonly<{
  client: AppLoginClient;
  started: StartedBrowserLoginPairing;
}>): Effect.Effect<StoredBearer, SessionFailure> => {
  const poll = (delay: Duration.Duration): Effect.Effect<StoredBearer, SessionFailure> =>
    Effect.gen(function* () {
      yield* Effect.sleep(delay);

      if (!DateTime.isLessThan(yield* DateTime.now, started.expiresAt)) {
        return yield* SessionFailure.make({ reason: "PairingExpired" });
      }

      const redeemed = yield* redeemOnce(client, started);

      return Redemption.$is("Redeemed")(redeemed)
        ? redeemed.bearer
        : yield* poll(redeemed.retryAfter);
    });

  return poll(Duration.zero);
};
