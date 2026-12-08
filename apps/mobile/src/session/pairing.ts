import {
  type AppLoginApi,
  BrowserLoginPairingInvalidApi,
  BrowserLoginPollingRateLimitedApi,
  PendingBrowserLoginPairing,
  type StartedBrowserLoginPairing,
} from "@fidy/server/client";
import { DateTime, Duration, Effect, Redacted, Result, Schema } from "effect";
import type { HttpApiClient } from "effect/http-api";
import { SessionFailure } from "./contract";
import type { StoredBearer } from "./secure-storage";

export type AppLoginClient = HttpApiClient.ForApi<typeof AppLoginApi>;

const redeemOnce = (
  client: AppLoginClient,
  started: StartedBrowserLoginPairing
): Effect.Effect<Result.Result<StoredBearer, Duration.Duration>, SessionFailure> =>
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
          ? Result.fail(Duration.seconds(redeemed.pollingIntervalSeconds))
          : Result.succeed(redeemed.session)
      ),
      Effect.catchIf(Schema.is(BrowserLoginPollingRateLimitedApi), (limited) =>
        Effect.succeed(Result.fail(Duration.seconds(limited.error.retryAfterSeconds)))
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

      return Result.isSuccess(redeemed) ? redeemed.success : yield* poll(redeemed.failure);
    });

  return poll(Duration.zero);
};
