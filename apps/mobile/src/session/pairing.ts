import {
  type AppLoginApi,
  BrowserLoginPairingInvalidApi,
  BrowserLoginPollingRateLimitedApi,
  PendingBrowserLoginPairing,
  type StartedBrowserLoginPairing,
} from "@fidy/server/client";
import { Data, DateTime, Duration, Effect, Predicate, Redacted, Schema } from "effect";
import { HttpClientError } from "effect/http";
import type { HttpApiClient } from "effect/http-api";
import { SessionFailure } from "./contract";
import type { StoredBearer } from "./secure-storage";
import { failureDiagnostic } from "@/transport/diagnostics";

export type AppLoginClient = HttpApiClient.ForApi<typeof AppLoginApi>;

type Redemption = Data.TaggedEnum<{
  Redeemed: { readonly bearer: StoredBearer };
  Pending: { readonly retryAfter: Duration.Duration };
  Refused: {};
  Unanswered: {};
}>;

const Redemption = Data.taggedEnum<Redemption>();

export type RedemptionPolling = "failFast" | "tolerant";

const limitedStatus = 429;

const firstServerFailureStatus = 500;

const lastPollMargin = Duration.seconds(1);

const failed = (reason: SessionFailure["reason"]): SessionFailure =>
  SessionFailure.make({ reason });

const canRecover = (failure: unknown): boolean =>
  HttpClientError.isHttpClientError(failure) &&
  (Predicate.isTagged(failure.reason, "TransportError") ||
    failure.response?.status === limitedStatus ||
    (failure.response?.status ?? 0) >= firstServerFailureStatus);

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
      Effect.catch((failure): Effect.Effect<Redemption, SessionFailure> => {
        if (Schema.is(BrowserLoginPairingInvalidApi)(failure)) {
          return Effect.succeed(Redemption.Refused());
        }

        return canRecover(failure)
          ? Effect.succeed(Redemption.Unanswered())
          : Effect.fail(failed("Unavailable"));
      })
    );

type EarlierPolls = Readonly<{ refused: boolean; unanswered: boolean }>;

const nothingInDoubt: EarlierPolls = { refused: false, unanswered: false };

export const redeemApprovedPairing = ({
  client,
  started,
  polling,
}: Readonly<{
  client: AppLoginClient;
  started: StartedBrowserLoginPairing;
  polling: RedemptionPolling;
}>): Effect.Effect<StoredBearer, SessionFailure> => {
  const tolerant = polling === "tolerant";
  const interval = Duration.seconds(started.pollingIntervalSeconds);

  const poll = (
    delay: Duration.Duration,
    earlier: EarlierPolls
  ): Effect.Effect<StoredBearer, SessionFailure> =>
    Effect.gen(function* () {
      const lifeLeft = DateTime.distance(yield* DateTime.now, started.expiresAt);

      const longestWait =
        !earlier.refused && Duration.isGreaterThan(lifeLeft, lastPollMargin)
          ? Duration.subtract(lifeLeft, lastPollMargin)
          : lifeLeft;

      yield* Effect.sleep(tolerant ? Duration.min(delay, longestWait) : delay);

      if (!DateTime.isLessThan(yield* DateTime.now, started.expiresAt)) {
        return yield* failed("PairingExpired");
      }

      return yield* Redemption.$match(yield* redeemOnce(client, started), {
        Redeemed: ({ bearer }) => Effect.succeed(bearer),
        Pending: ({ retryAfter }) => poll(retryAfter, nothingInDoubt),
        Unanswered: () =>
          tolerant
            ? poll(interval, { ...earlier, unanswered: true })
            : Effect.fail(failed("Unavailable")),
        Refused: () =>
          tolerant && !earlier.refused
            ? poll(interval, { ...earlier, refused: true })
            : Effect.fail(failed(earlier.unanswered ? "Unavailable" : "PairingRefused")),
      });
    });

  return poll(Duration.zero, nothingInDoubt);
};
