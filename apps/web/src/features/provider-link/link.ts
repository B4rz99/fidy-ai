import { Effect, type Redacted, type Schema } from "effect";
import type { HttpClientError } from "effect/http";
import {
  type ProviderEndpoints,
  type ProviderPairing,
  awaitProviderVerification,
  closeProviderPopup,
  makeProviderPoller,
  pairingProof,
  providerEndpoints,
} from "@/browser/provider-popup";
import type { AuthenticationProvider, BackupRecoveryCode, WebAuthClient } from "@/transport/client";

export type LinkOutcome =
  | Readonly<{ status: "disclosed"; code: Redacted.Redacted<BackupRecoveryCode> }>
  | Readonly<{ status: "owned" | "linked" | "stale" | "refused" | "cancelled" | "uncertain" }>;

type LinkRefusal = Exclude<
  Effect.Error<ReturnType<ProviderEndpoints["link"]>>,
  HttpClientError.HttpClientError | Schema.SchemaError
>;

const refusal = (error: LinkRefusal): LinkOutcome =>
  error.status === "invalid" || error.status === "unavailable"
    ? { status: "refused" }
    : { status: error.status };

const linkVerified = (
  api: ProviderEndpoints,
  pairing: ProviderPairing
): Effect.Effect<LinkOutcome> =>
  api.link({ payload: pairingProof(pairing) }).pipe(
    Effect.map((linked): LinkOutcome => ({ status: "disclosed", code: linked.backupRecoveryCode })),
    Effect.tapError(Effect.logDebug),
    Effect.catchTags({
      HttpClientError: () => Effect.succeed<LinkOutcome>({ status: "uncertain" }),
      SchemaError: () => Effect.succeed<LinkOutcome>({ status: "uncertain" }),
    }),
    Effect.catch((error) => Effect.succeed(refusal(error)))
  );

export const linkProvider = Effect.fn("linkProvider")(
  function* (
    webAuthClient: WebAuthClient,
    { provider, popup }: Readonly<{ provider: AuthenticationProvider; popup: Window }>
  ) {
    const client = yield* webAuthClient;
    const api = providerEndpoints({ client, provider });
    const pairing = yield* client.browserLogin.startPairing();

    const started = yield* api.start({
      payload: { ...pairingProof(pairing), intent: "link" },
    });

    if (popup.closed) return { status: "cancelled" } satisfies LinkOutcome;
    popup.location.replace(started.authorizationUrl);

    const verification = yield* awaitProviderVerification({
      status: api.status,
      pairing,
      popup,
      poll: makeProviderPoller(),
    }).pipe(
      Effect.as("verified" as const),
      Effect.catch((failure) => Effect.succeed(failure))
    );

    closeProviderPopup(popup);

    if (verification !== "verified") {
      return { status: verification === "cancelled" ? "cancelled" : "refused" } as const;
    }

    return yield* linkVerified(api, pairing);
  },
  (effect, _webAuthClient, { popup }) =>
    effect.pipe(
      Effect.tapCause(Effect.logDebug),
      Effect.catchCause(() => Effect.succeed<LinkOutcome>({ status: "refused" })),
      Effect.ensuring(Effect.sync(() => closeProviderPopup(popup)))
    )
);
