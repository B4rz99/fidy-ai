import { Data, DateTime, Duration, Effect, Option, Schema } from "effect";
import {
  BrowserLoginPairingInvalidApi,
  BrowserLoginPollingRateLimitedApi,
  type WebAuthClient,
  type WebAuthSuccess,
} from "@/transport/client";
import { isUnanswered } from "@/transport/unanswered-request";
import { type ProviderPairing, pairingProof } from "./provider-popup";

type Client = WebAuthClient["Service"];

type PollAttempt = Data.TaggedEnum<{
  Invalid: {};
  SlowDown: Readonly<{ retryAfterSeconds: number }>;
  Unanswered: {};
  Unexpected: {};
  Success: Readonly<{ value: WebAuthSuccess<"browserLogin", "redeemPairing"> }>;
}>;

const PollAttempt = Data.taggedEnum<PollAttempt>();

type PollFailure = Effect.Error<ReturnType<Client["browserLogin"]["redeemPairing"]>>;

const classifyPollFailure = (failure: PollFailure): PollAttempt => {
  if (failure.pipe(Schema.decodeUnknownOption(BrowserLoginPairingInvalidApi), Option.isSome)) {
    return PollAttempt.Invalid();
  }

  return failure.pipe(
    Schema.decodeUnknownOption(BrowserLoginPollingRateLimitedApi),
    Option.match({
      onNone: () => (isUnanswered(failure) ? PollAttempt.Unanswered() : PollAttempt.Unexpected()),
      onSome: ({ error: detail }) =>
        PollAttempt.SlowDown({ retryAfterSeconds: detail.retryAfterSeconds }),
    })
  );
};

const requestPairingPoll = (client: Client, pairing: ProviderPairing): Effect.Effect<PollAttempt> =>
  client.browserLogin.redeemPairing({ payload: pairingProof(pairing) }).pipe(
    Effect.match({
      onFailure: classifyPollFailure,
      onSuccess: (value) => PollAttempt.Success({ value }),
    }),
    Effect.catchDefect(() => Effect.succeed(PollAttempt.Unexpected()))
  );

export type PairingSettlement = Data.TaggedEnum<{
  Authenticated: {};
  Invalid: {};
  Uncertain: {};
  Expired: {};
}>;

export const PairingSettlement = Data.taggedEnum<PairingSettlement>();

type Redemption = Readonly<{
  client: Client;
  pairing: ProviderPairing;
  sessionIssued: Effect.Effect<boolean>;
  approved: Effect.Effect<void>;
}>;

type PollProgress = Readonly<{ intervalSeconds: number; responseLost: boolean }>;

export const awaitNextPoll = ({
  approved,
  intervalSeconds,
}: Pick<Redemption, "approved"> & Pick<PollProgress, "intervalSeconds">): Effect.Effect<void> =>
  approved.pipe(Effect.timeoutOption(Duration.seconds(intervalSeconds)), Effect.asVoid);

const pollUntilSettled = Effect.fnUntraced(function* (
  redemption: Redemption,
  progress: PollProgress
): Effect.fn.Return<PairingSettlement> {
  const { client, pairing, sessionIssued, approved } = redemption;

  if (!DateTime.isLessThan(yield* DateTime.now, pairing.expiresAt)) {
    return PairingSettlement.Expired();
  }

  const pollAfter = (
    wait: Effect.Effect<void>,
    following: PollProgress
  ): Effect.Effect<PairingSettlement> =>
    wait.pipe(Effect.andThen(pollUntilSettled(redemption, following)));

  const pollAgain = (following: PollProgress): Effect.Effect<PairingSettlement> =>
    pollAfter(awaitNextPoll({ approved, intervalSeconds: following.intervalSeconds }), following);

  const slowedTo = (seconds: number): PollProgress => ({
    ...progress,
    intervalSeconds: Math.max(progress.intervalSeconds, seconds),
  });

  const authenticatedOr = (
    unconfirmed: Effect.Effect<PairingSettlement>
  ): Effect.Effect<PairingSettlement> =>
    Effect.flatMap(sessionIssued, (issued) =>
      issued ? Effect.succeed(PairingSettlement.Authenticated()) : unconfirmed
    );

  const uncertain = Effect.succeed(PairingSettlement.Uncertain());

  return yield* PollAttempt.$match(yield* requestPairingPoll(client, pairing), {
    Invalid: () =>
      progress.responseLost
        ? authenticatedOr(uncertain)
        : Effect.succeed(PairingSettlement.Invalid()),
    SlowDown: ({ retryAfterSeconds }) => {
      const following = slowedTo(retryAfterSeconds);

      return pollAfter(Effect.sleep(Duration.seconds(following.intervalSeconds)), following);
    },
    Unanswered: () => authenticatedOr(pollAgain({ ...progress, responseLost: true })),
    Unexpected: () => authenticatedOr(uncertain),
    Success: ({ value }) =>
      value.status === "pending_approval"
        ? pollAgain(slowedTo(value.pollingIntervalSeconds))
        : Effect.succeed(PairingSettlement.Authenticated()),
  });
});

export const settlePairing = Effect.fn("BrowserLoginPairing.settle")(function* (
  redemption: Redemption
): Effect.fn.Return<PairingSettlement> {
  const { expiresAt, pollingIntervalSeconds } = redemption.pairing;

  return yield* pollUntilSettled(redemption, {
    intervalSeconds: pollingIntervalSeconds,
    responseLost: false,
  }).pipe(
    Effect.timeoutOrElse({
      duration: DateTime.distance(yield* DateTime.now, expiresAt),
      orElse: () => Effect.succeed(PairingSettlement.Expired()),
    })
  );
});
