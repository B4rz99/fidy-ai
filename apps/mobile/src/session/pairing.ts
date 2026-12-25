import {
  type AppLoginApi,
  BrowserLoginPairingInvalidApi,
  BrowserLoginPollingRateLimitedApi,
  PendingBrowserLoginPairing,
  type StartedBrowserLoginPairing,
} from "@fidy/server/client";
import { Data, DateTime, Duration, Effect, Option, Predicate, Redacted, Schema } from "effect";
import { HttpClientError } from "effect/http";
import type { HttpApiClient } from "effect/http-api";
import { SessionFailure } from "./contract";
import type { StoredBearer } from "./secure-storage";
import { failureDiagnostic } from "@/transport/diagnostics";

export type AppLoginClient = HttpApiClient.ForApi<typeof AppLoginApi>;

type Redemption = Data.TaggedEnum<{
  Redeemed: { readonly bearer: StoredBearer };
  Pending: { readonly retryAfter: Duration.Duration };
  Unanswered: {};
  Refused: {};
}>;

const Redemption = Data.taggedEnum<Redemption>();

const firstRefusalStatus = 300;

const firstServerFailureStatus = 500;

const lastPollMargin = Duration.seconds(3);

export const isUnanswered = (failure: unknown): boolean => {
  if (Schema.isSchemaError(failure)) return false;

  if (!HttpClientError.isHttpClientError(failure)) return true;

  const response = Option.fromNullishOr(failure.response);

  return Option.match(response, {
    onNone: () => Predicate.isTagged(failure.reason, "TransportError"),
    onSome: ({ status }) => status < firstRefusalStatus || status >= firstServerFailureStatus,
  });
};

const unavailable = (): SessionFailure => SessionFailure.make({ reason: "Unavailable" });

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
      Effect.catchIf(Schema.is(BrowserLoginPairingInvalidApi), () =>
        Effect.succeed(Redemption.Refused())
      ),
      Effect.catchIf(isUnanswered, () => Effect.succeed(Redemption.Unanswered())),
      Effect.mapError(unavailable)
    );

export type RefusalPolicy = "final" | "askAgain";

type PollProgress = Readonly<{
  interval: Duration.Duration;
  responseLost: boolean;
  refused: boolean;
}>;

export const redeemApprovedPairing = ({
  client,
  started,
  onRefusal,
}: Readonly<{
  client: AppLoginClient;
  started: StartedBrowserLoginPairing;
  onRefusal: RefusalPolicy;
}>): Effect.Effect<StoredBearer, SessionFailure> => {
  const expired = Effect.fail(SessionFailure.make({ reason: "PairingExpired" }));

  const refusalAfter = ({ responseLost }: PollProgress): SessionFailure =>
    SessionFailure.make({ reason: responseLost ? "RefusedAfterLostAnswer" : "PairingRefused" });

  const poll = (progress: PollProgress): Effect.Effect<StoredBearer, SessionFailure> =>
    Effect.gen(function* () {
      if (!DateTime.isLessThan(yield* DateTime.now, started.expiresAt)) return yield* expired;

      const next = (following: PollProgress): Effect.Effect<StoredBearer, SessionFailure> =>
        Effect.gen(function* () {
          const untilLastPoll = (yield* DateTime.now).pipe(
            DateTime.distance(started.expiresAt),
            Duration.subtract(lastPollMargin)
          );

          const oneWaitLeft = Duration.isLessThan(
            untilLastPoll,
            following.interval.pipe(Duration.times(2), Duration.sum(lastPollMargin))
          );

          yield* Effect.sleep(
            oneWaitLeft ? Duration.max(following.interval, untilLastPoll) : following.interval
          );

          return yield* poll(following);
        });

      return yield* Redemption.$match(yield* redeemOnce(client, started), {
        Redeemed: ({ bearer }) => Effect.succeed(bearer),
        Pending: ({ retryAfter }) => next({ ...progress, interval: retryAfter, refused: false }),
        Unanswered: () => next({ ...progress, responseLost: true }),
        Refused: () =>
          onRefusal === "askAgain" && !progress.refused
            ? next({ ...progress, refused: true })
            : Effect.fail(refusalAfter(progress)),
      });
    });

  return Effect.gen(function* () {
    const remaining = DateTime.distance(yield* DateTime.now, started.expiresAt);

    return yield* poll({
      interval: Duration.seconds(started.pollingIntervalSeconds),
      responseLost: false,
      refused: false,
    }).pipe(Effect.timeoutOrElse({ duration: remaining, orElse: () => expired }));
  });
};
