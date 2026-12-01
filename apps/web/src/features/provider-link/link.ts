import { Clock, DateTime, Effect, Predicate, Redacted, Schema } from "effect";
import type {
  AuthenticationProvider,
  BackupRecoveryCode,
  WebAuthClient,
  WebAuthSuccess,
} from "@/transport/client";

type Client = WebAuthClient["Service"];

type Pairing = WebAuthSuccess<"browserLogin", "startPairing">;

export type LinkOutcome =
  | Readonly<{ status: "disclosed"; code: Redacted.Redacted<BackupRecoveryCode> }>
  | Readonly<{ status: "owned" | "linked" | "stale" | "refused" | "cancelled" | "uncertain" }>;

const pollIntervalMilliseconds = 1_000;

const endpoints = (
  client: Client,
  provider: AuthenticationProvider
): Pick<Client["providerAuthentication"], "start" | "status" | "link"> => {
  const api = client.providerAuthentication;

  return provider === "google"
    ? api
    : { start: api.startMicrosoft, status: api.statusMicrosoft, link: api.linkMicrosoft };
};

type PairingProof = Readonly<{
  pairingId: Pairing["pairingId"];
  privateVerifier: Redacted.Redacted.Value<Pairing["privateVerifier"]>;
}>;

const proof = (pairing: Pairing): PairingProof => ({
  pairingId: pairing.pairingId,
  privateVerifier: Redacted.value(pairing.privateVerifier),
});

const isDOMException = Schema.is(Schema.instanceOf(DOMException));

const closeFirstPartyPopup = (popup: Window): void => {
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

type Verification = "verified" | "rejected" | "cancelled";

const awaitVerification = (
  api: ReturnType<typeof endpoints>,
  pairing: Pairing,
  popup: Window
): Effect.Effect<Verification, Effect.Error<ReturnType<typeof api.status>>> =>
  Effect.gen(function* () {
    const deadline = DateTime.toEpochMillis(pairing.expiresAt);

    while ((yield* Clock.currentTimeMillis) < deadline) {
      yield* Effect.sleep(pollIntervalMilliseconds);
      const closed = popup.closed;
      const reply = yield* api.status({ payload: proof(pairing) });

      if (reply.status === "verified") return "verified";

      if (reply.status === "rejected") return "rejected";

      if (closed) return "cancelled";
    }

    return "rejected";
  });

const refusal = (error: unknown): LinkOutcome => {
  if (Predicate.hasProperty(error, "status")) {
    if (error.status === "owned") return { status: "owned" };

    if (error.status === "linked") return { status: "linked" };

    if (error.status === "stale") return { status: "stale" };
  }

  return { status: "refused" };
};

const linkVerified = (
  api: ReturnType<typeof endpoints>,
  pairing: Pairing
): Effect.Effect<LinkOutcome> =>
  api.link({ payload: proof(pairing) }).pipe(
    Effect.map((linked): LinkOutcome => ({ status: "disclosed", code: linked.backupRecoveryCode })),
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
    const api = endpoints(client, provider);
    const pairing = yield* client.browserLogin.startPairing();

    const started = yield* api.start({
      payload: { ...proof(pairing), intent: "link", consentRevision: "" },
    });

    if (popup.closed) return { status: "cancelled" } satisfies LinkOutcome;
    popup.location.replace(started.authorizationUrl);
    const verification = yield* awaitVerification(api, pairing, popup);
    closeFirstPartyPopup(popup);

    if (verification !== "verified") {
      return { status: verification === "cancelled" ? "cancelled" : "refused" } as const;
    }

    return yield* linkVerified(api, pairing);
  },
  (effect, _webAuthClient, { popup }) =>
    effect.pipe(
      Effect.tapCause(Effect.logDebug),
      Effect.catchCause(() => Effect.succeed<LinkOutcome>({ status: "refused" })),
      Effect.ensuring(Effect.sync(() => closeFirstPartyPopup(popup)))
    )
);
