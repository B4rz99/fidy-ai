import { Cause, Clock, DateTime, Effect, Option, Redacted, Schema } from "effect";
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

const isDOMException = Schema.is(Schema.instanceOf(DOMException));

export const closeProviderPopup = (popup: Window): void => {
  if (popup.closed) return;
  let location: string;

  try {
    location = popup.location.href;
  } catch (cause) {
    if (isDOMException(cause) && cause.name === "SecurityError") return;
    throw cause;
  }

  if (location === "about:blank" || new URL(location).origin === window.location.origin) {
    popup.close();
  }
};

type StatusError = Effect.Error<ReturnType<ProviderEndpoints["status"]>>;

export type ProviderPoll = (
  status: ProviderEndpoints["status"],
  input: Readonly<{ pairing: ProviderPairing; beforeRequest: () => void }>
) => Effect.Effect<WebAuthSuccess<"providerAuthentication", "status">, StatusError>;

export const makeProviderPoller = (): ProviderPoll => {
  const intervalMilliseconds = 1_000;
  let readyAt = 0;

  return (status, { pairing, beforeRequest }): ReturnType<ProviderPoll> =>
    Effect.gen(function* () {
      const current = yield* Clock.currentTimeMillis;

      if (readyAt > current) yield* Effect.sleep(readyAt - current);
      readyAt = (yield* Clock.currentTimeMillis) + intervalMilliseconds;
      beforeRequest();
      const result = yield* status({ payload: pairingProof(pairing) });
      readyAt = (yield* Clock.currentTimeMillis) + intervalMilliseconds;

      return result;
    });
};

export type ProviderVerification = Readonly<{
  status: ProviderEndpoints["status"];
  pairing: ProviderPairing;
  popup: Window;
  poll: ProviderPoll;
}>;

const pollVerification = (
  input: ProviderVerification
): Effect.Effect<void, StatusError | "rejected" | "cancelled"> =>
  Effect.gen(function* () {
    let popupClosed = input.popup.closed;

    const result = yield* input
      .poll(input.status, {
        pairing: input.pairing,
        beforeRequest: () => {
          popupClosed = input.popup.closed;
        },
      })
      .pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          () => Effect.fail(input.popup.closed ? ("cancelled" as const) : ("rejected" as const))
        )
      );

    if (result.status === "verified") return;

    if (result.status === "rejected") return yield* Effect.fail("rejected" as const);

    if (popupClosed) return yield* Effect.fail("cancelled" as const);

    return yield* pollVerification(input);
  });

export const awaitProviderVerification = (
  input: ProviderVerification
): Effect.Effect<void, "rejected" | "cancelled"> =>
  Effect.gen(function* () {
    const remaining =
      DateTime.toEpochMillis(input.pairing.expiresAt) - (yield* Clock.currentTimeMillis);

    if (remaining <= 0) return yield* Effect.fail("rejected" as const);

    return yield* pollVerification(input).pipe(
      Effect.timeoutOrElse({ duration: remaining, orElse: () => Effect.fail("rejected" as const) }),
      Effect.mapError((error) => (error === "cancelled" ? error : ("rejected" as const)))
    );
  });

export const openProviderPopup = (): Option.Option<Window> => {
  const popup = window.open("about:blank", "_blank", "popup,width=500,height=700");

  if (popup !== null) popup.opener = null;

  return Option.fromNullishOr(popup);
};
