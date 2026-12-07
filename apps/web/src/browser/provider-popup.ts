import { Clock, DateTime, Effect, Option, Redacted } from "effect";
import type { AuthenticationProvider, WebAuthClient, WebAuthSuccess } from "@/transport/client";

type Client = WebAuthClient["Service"];

export type ProviderPairing = WebAuthSuccess<"browserLogin", "startPairing">;

export type ProviderEndpoints = Pick<
  Client["providerAuthentication"],
  "start" | "status" | "complete" | "link"
>;

export const providerEndpoints = ({
  client,
  provider,
}: Readonly<{ client: Client; provider: AuthenticationProvider }>): ProviderEndpoints => {
  const api = client.providerAuthentication;

  return provider === "google"
    ? api
    : {
        start: api.startMicrosoft,
        status: api.statusMicrosoft,
        complete: api.completeMicrosoft,
        link: api.linkMicrosoft,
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

export type ProviderPopup = {
  closed: boolean;
  location: Pick<Location, "replace">;
  close: () => void;
};

export type ProviderPopupOpener = () => Option.Option<ProviderPopup>;

export const closeProviderPopup = (popup: ProviderPopup): void => {
  if (!popup.closed) popup.close();
};

type StatusError = Effect.Error<ReturnType<ProviderEndpoints["status"]>>;

export type ProviderPoll = (
  status: ProviderEndpoints["status"],
  input: Readonly<{ pairing: ProviderPairing }>
) => Effect.Effect<WebAuthSuccess<"providerAuthentication", "status">, StatusError>;

export const makeProviderPoller = (): ProviderPoll => {
  const intervalMilliseconds = 1_000;
  let readyAt = 0;

  return (status, { pairing }): ReturnType<ProviderPoll> =>
    Effect.gen(function* () {
      const current = yield* Clock.currentTimeMillis;

      if (readyAt > current) yield* Effect.sleep(readyAt - current);
      readyAt = (yield* Clock.currentTimeMillis) + intervalMilliseconds;
      const result = yield* status({ payload: pairingProof(pairing) });
      readyAt = (yield* Clock.currentTimeMillis) + intervalMilliseconds;

      return result;
    });
};

export type ProviderVerification = Readonly<{
  status: ProviderEndpoints["status"];
  pairing: ProviderPairing;
  poll: ProviderPoll;
}>;

const pollVerification = (
  input: ProviderVerification
): Effect.Effect<void, StatusError | "rejected"> =>
  Effect.gen(function* () {
    const result = yield* input.poll(input.status, { pairing: input.pairing });

    if (result.status === "verified") return;

    if (result.status === "rejected") return yield* Effect.fail("rejected" as const);

    return yield* pollVerification(input);
  });

export const awaitProviderVerification = (
  input: ProviderVerification
): Effect.Effect<void, "rejected"> =>
  Effect.gen(function* () {
    const remaining =
      DateTime.toEpochMillis(input.pairing.expiresAt) - (yield* Clock.currentTimeMillis);

    if (remaining <= 0) return yield* Effect.fail("rejected" as const);

    return yield* pollVerification(input).pipe(
      Effect.timeoutOrElse({ duration: remaining, orElse: () => Effect.fail("rejected" as const) }),
      Effect.mapError(() => "rejected" as const)
    );
  });

export const openProviderPopup = (): Option.Option<ProviderPopup> => {
  const popup = window.open("about:blank", "_blank", "popup,width=500,height=700");

  if (popup !== null) popup.opener = null;

  return Option.fromNullishOr(popup);
};
