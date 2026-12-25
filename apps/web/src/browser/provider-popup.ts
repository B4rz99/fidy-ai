import {
  Clock,
  DateTime,
  Duration,
  Effect,
  Option,
  Queue,
  Redacted,
  Schema,
  type Scope,
} from "effect";
import { HttpClientError } from "effect/http";
import { providerReturnChannelName, providerReturnMessage } from "@/session/authentication-channel";
import {
  type AuthenticationProvider,
  ProviderRequestLimited,
  type WebAuthClient,
  type WebAuthSuccess,
} from "@/transport/client";
import { isUnanswered } from "@/transport/unanswered-request";

type Client = WebAuthClient["Service"];

export type ProviderPairing = WebAuthSuccess<"browserLogin", "startPairing">;

export type ProviderEndpoints = Pick<
  Client["providerAuthentication"],
  "start" | "status" | "complete"
>;

export type LinkProvider = Exclude<AuthenticationProvider, "apple">;

export type LinkEndpoints = ProviderEndpoints & Pick<Client["providerAuthentication"], "link">;

export const providerEndpoints = ({
  client,
  provider,
}: Readonly<{ client: Client; provider: AuthenticationProvider }>): ProviderEndpoints => {
  const api = client.providerAuthentication;

  if (provider === "google") return api;

  return provider === "microsoft"
    ? { start: api.startMicrosoft, status: api.statusMicrosoft, complete: api.completeMicrosoft }
    : { start: api.startApple, status: api.statusApple, complete: api.completeApple };
};

export const linkEndpoints = ({
  client,
  provider,
}: Readonly<{ client: Client; provider: LinkProvider }>): LinkEndpoints => {
  const api = client.providerAuthentication;

  return {
    ...providerEndpoints({ client, provider }),
    link: provider === "google" ? api.link : api.linkMicrosoft,
  };
};

type PairingProof = Readonly<{
  pairingId: ProviderPairing["pairingId"];
  privateVerifier: Redacted.Redacted.Value<ProviderPairing["privateVerifier"]>;
}>;

export const pairingProof = (pairing: ProviderPairing): PairingProof => ({
  pairingId: pairing.pairingId,
  privateVerifier: Redacted.value(pairing.privateVerifier),
});

export const closeProviderPopup = (popup: Window): void => {
  if (!popup.closed) popup.close();
};

const isLimited = Schema.is(ProviderRequestLimited);

export const whenAdmitted =
  ({ expiresAt }: Pick<ProviderPairing, "expiresAt">) =>
  <A, E, R>(request: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    request.pipe(
      Effect.catch((failure) =>
        Effect.gen(function* () {
          if (!isLimited(failure)) return yield* Effect.fail(failure);

          const wait = Duration.seconds(failure.error.retryAfterSeconds);
          const admittedAt = DateTime.addDuration(yield* DateTime.now, wait);

          if (!DateTime.isLessThan(admittedAt, expiresAt)) return yield* Effect.fail(failure);

          yield* Effect.sleep(wait);

          return yield* request.pipe(whenAdmitted({ expiresAt }));
        })
      )
    );

type StatusError = Effect.Error<ReturnType<ProviderEndpoints["status"]>>;

export type ProviderPoll = (
  status: ProviderEndpoints["status"],
  input: Readonly<{ pairing: ProviderPairing }>
) => Effect.Effect<WebAuthSuccess<"providerAuthentication", "status">, StatusError>;

export const makeProviderPoller = (): ProviderPoll => {
  const minimumIntervalMilliseconds = 1_000;
  let readyAt = 0;

  return (status, { pairing }): ReturnType<ProviderPoll> =>
    Effect.gen(function* () {
      const current = yield* Clock.currentTimeMillis;

      if (readyAt > current) yield* Effect.sleep(readyAt - current);
      readyAt = (yield* Clock.currentTimeMillis) + minimumIntervalMilliseconds;
      const result = yield* status({ payload: pairingProof(pairing) });
      readyAt = (yield* Clock.currentTimeMillis) + minimumIntervalMilliseconds;

      return result;
    });
};

export type ProviderVerification = Readonly<{
  status: ProviderEndpoints["status"];
  pairing: ProviderPairing;
  poll: ProviderPoll;
}>;

const ProviderReturn = Schema.Literal(providerReturnMessage);

const openReturnChannel = (returned: () => void): BroadcastChannel => {
  const channel = new BroadcastChannel(providerReturnChannelName);
  channel.onmessage = (event): void => {
    if (Option.isSome(Schema.decodeUnknownOption(ProviderReturn)(event.data))) returned();
  };

  return channel;
};

const observeReturnSignals: Effect.Effect<Queue.Dequeue<void>, never, Scope.Scope> = Effect.gen(
  function* () {
    const returnSignals = yield* Queue.sliding<void>(1);

    if (typeof BroadcastChannel === "undefined") return returnSignals;

    yield* Effect.acquireRelease(
      Effect.sync(() => openReturnChannel(() => Queue.offerUnsafe(returnSignals, undefined))),
      (channel) => Effect.sync(() => channel.close())
    );

    return returnSignals;
  }
);

const backupInterval = "5 seconds";

const pollVerification = (
  input: ProviderVerification,
  returnSignals: Queue.Dequeue<void>
): Effect.Effect<void, StatusError | "rejected"> =>
  Effect.gen(function* () {
    const status = yield* input.poll(input.status, { pairing: input.pairing }).pipe(
      whenAdmitted(input.pairing),
      Effect.map((result) => result.status),
      Effect.tapError(Effect.logDebug),
      Effect.catchIf(
        (failure) => HttpClientError.isHttpClientError(failure) && isUnanswered(failure),
        () => Effect.succeed("pending" as const)
      )
    );

    if (status === "verified") return;

    if (status === "rejected") return yield* Effect.fail("rejected" as const);

    yield* Queue.take(returnSignals).pipe(Effect.timeoutOption(backupInterval));

    return yield* pollVerification(input, returnSignals);
  });

export const awaitProviderVerification = (
  input: ProviderVerification
): Effect.Effect<void, "rejected"> =>
  Effect.gen(function* () {
    const remaining =
      DateTime.toEpochMillis(input.pairing.expiresAt) - (yield* Clock.currentTimeMillis);

    if (remaining <= 0) return yield* Effect.fail("rejected" as const);

    return yield* observeReturnSignals.pipe(
      Effect.flatMap((returnSignals) => pollVerification(input, returnSignals)),
      Effect.scoped,
      Effect.timeoutOrElse({ duration: remaining, orElse: () => Effect.fail("rejected" as const) }),
      Effect.mapError(() => "rejected" as const)
    );
  });

export const openProviderPopup = (): Option.Option<Window> => {
  const popup = window.open("about:blank", "_blank", "popup,width=500,height=700");

  if (popup !== null) popup.opener = null;

  return Option.fromNullishOr(popup);
};
