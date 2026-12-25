import {
  AppProviderReturnProof,
  AppleIdentityToken,
  type BackupRecoveryCode,
  type ProviderCompletion,
  ProviderRefusal,
  ProviderRequestLimited,
  type StartAppProviderAuthentication,
  type StartedBrowserLoginPairing,
  appProviderPaths,
  appProviderReturnParameter,
  appProviderTicketParameter,
} from "@fidy/server/client";
import { DateTime, Duration, Effect, Option, Predicate, Redacted, Schedule, Schema } from "effect";
import { HttpClientError } from "effect/http";
import { SessionFailure } from "@/session/contract";
import { type AppLoginClient, isUnanswered } from "@/session/pairing";
import { failureDiagnostic } from "@/transport/diagnostics";
import type {
  AttemptIntent,
  Provider,
  ProviderSurfaces,
  SheetOutcome,
  SheetProvider,
} from "./contract";

export type ProviderAttempt = AttemptIntent &
  Readonly<{
    client: AppLoginClient;
    apiOrigin: string;
    surfaces: ProviderSurfaces;
    provider: Provider;
  }>;

type SheetAttempt = ProviderAttempt & Readonly<{ provider: SheetProvider }>;

const failure = (reason: SessionFailure["reason"]): SessionFailure =>
  SessionFailure.make({ reason });

const logged =
  (message: string, reason: SessionFailure["reason"]) =>
  (cause: unknown): Effect.Effect<never, SessionFailure> =>
    Effect.logWarning(message, failureDiagnostic(cause)).pipe(
      Effect.andThen(Effect.fail(failure(reason)))
    );

const isRefusal = Schema.is(ProviderRefusal);

const isLimited = Schema.is(ProviderRequestLimited);

const whenAdmitted =
  ({ expiresAt }: Pick<StartedBrowserLoginPairing, "expiresAt">) =>
  <A, E, R>(request: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    request.pipe(
      Effect.catch((cause) =>
        Effect.gen(function* () {
          if (!isLimited(cause)) return yield* Effect.fail(cause);

          const wait = Duration.seconds(cause.error.retryAfterSeconds);
          const admittedAt = DateTime.addDuration(yield* DateTime.now, wait);

          if (!DateTime.isLessThan(admittedAt, expiresAt)) return yield* Effect.fail(cause);

          yield* Effect.sleep(wait);

          return yield* request.pipe(whenAdmitted({ expiresAt }));
        })
      )
    );

const authorizeUrl = (
  { apiOrigin, provider }: SheetAttempt,
  ticket: Redacted.Redacted<string>
): string => {
  const url = new URL(appProviderPaths[provider].authorize, apiOrigin);
  url.searchParams.set(appProviderTicketParameter, Redacted.value(ticket));

  return url.href;
};

const decodeReturnProof = Schema.decodeUnknownOption(AppProviderReturnProof);

const returnParameterOf = Option.liftThrowable((url: string) =>
  new URL(url).searchParams.get(appProviderReturnParameter)
);

const returnProofOf = (outcome: SheetOutcome): Option.Option<typeof AppProviderReturnProof.Type> =>
  Predicate.isTagged(outcome, "Returned")
    ? Option.flatMap(returnParameterOf(outcome.url), decodeReturnProof)
    : Option.none();

type PairingProof = Readonly<{
  pairingId: StartedBrowserLoginPairing["pairingId"];
  privateVerifier: Redacted.Redacted.Value<StartedBrowserLoginPairing["privateVerifier"]>;
}>;

const proofOf = (pairing: StartedBrowserLoginPairing): PairingProof => ({
  pairingId: pairing.pairingId,
  privateVerifier: Redacted.value(pairing.privateVerifier),
});

const startPayload = (
  attempt: ProviderAttempt,
  proof: PairingProof
): StartAppProviderAuthentication =>
  attempt.intent === "signup"
    ? { ...proof, intent: attempt.intent, consentRevision: attempt.consentRevision }
    : { ...proof, intent: attempt.intent };

const recoveryCodeOf = (
  completion: ProviderCompletion
): Option.Option<Redacted.Redacted<BackupRecoveryCode>> =>
  completion.status === "created" ? Option.some(completion.backupRecoveryCode) : Option.none();

const refusedOrUncertain = (cause: unknown): Effect.Effect<never, SessionFailure> =>
  isRefusal(cause) && cause.status === "invalid"
    ? Effect.fail(failure("ApprovalRefused"))
    : logged("Provider authentication did not complete", "ApprovalUncertain")(cause);

const decodeIdentityToken = Schema.decodeUnknownOption(AppleIdentityToken);

const approveWithApple = Effect.fn("approveWithApple")(function* (
  attempt: ProviderAttempt,
  pairing: StartedBrowserLoginPairing
): Effect.fn.Return<Option.Option<Redacted.Redacted<BackupRecoveryCode>>, SessionFailure> {
  const { client, surfaces } = attempt;
  const proof = proofOf(pairing);

  const { nonce } = yield* client.appProviderAuthentication
    .startApple({ payload: startPayload(attempt, proof) })
    .pipe(Effect.catch(logged("Sign in with Apple did not start", "Unavailable")));

  const outcome = yield* surfaces.apple
    .signIn(nonce)
    .pipe(Effect.mapError(() => failure("Unavailable")));

  if (!Predicate.isTagged(outcome, "Signed")) return yield* failure("ApprovalCancelled");

  const identityToken = outcome.identityToken.pipe(Redacted.value, decodeIdentityToken);

  if (Option.isNone(identityToken)) return yield* failure("ApprovalRefused");

  const completion = yield* client.appProviderAuthentication
    .completeApple({ payload: { ...proof, identityToken: Redacted.make(identityToken.value) } })
    .pipe(whenAdmitted(pairing), Effect.catch(refusedOrUncertain));

  return recoveryCodeOf(completion);
});

const isLost = (cause: unknown): boolean =>
  HttpClientError.isHttpClientError(cause) && isUnanswered(cause);

const readStatus = Effect.fnUntraced(function* (
  { client, provider }: SheetAttempt,
  pairing: StartedBrowserLoginPairing
) {
  const uncertain = failure("ApprovalUncertain");

  return yield* client.appProviderAuthentication
    .status({ params: { provider }, payload: proofOf(pairing) })
    .pipe(
      whenAdmitted(pairing),
      Effect.tapError((cause) =>
        Effect.logWarning("Provider authentication status was not read", failureDiagnostic(cause))
      ),
      Effect.retry({
        while: isLost,
        schedule: Schedule.spaced(Duration.seconds(pairing.pollingIntervalSeconds)),
      }),
      Effect.mapError(() => uncertain),
      Effect.timeoutOrElse({
        duration: DateTime.distance(yield* DateTime.now, pairing.expiresAt),
        orElse: () => Effect.fail(uncertain),
      })
    );
});

const approveWithSheet = Effect.fn("approveWithSheet")(function* (
  attempt: SheetAttempt,
  pairing: StartedBrowserLoginPairing
): Effect.fn.Return<Option.Option<Redacted.Redacted<BackupRecoveryCode>>, SessionFailure> {
  const { client, provider, surfaces } = attempt;
  const proof = proofOf(pairing);
  const params = { provider };

  const { ticket } = yield* client.appProviderAuthentication
    .start({ params, payload: startPayload(attempt, proof) })
    .pipe(Effect.catch(logged("Provider authentication did not start", "Unavailable")));

  const outcome = yield* surfaces.sheet
    .open(authorizeUrl(attempt, ticket))
    .pipe(Effect.catch(logged("The provider sheet did not open", "Unavailable")));

  const { status } = yield* readStatus(attempt, pairing);

  if (status === "rejected") return yield* failure("ApprovalRefused");

  if (status === "pending") {
    return yield* failure(
      Predicate.isTagged(outcome, "Dismissed") ? "ApprovalCancelled" : "ApprovalUncertain"
    );
  }

  const returnProof = returnProofOf(outcome);

  if (Option.isNone(returnProof)) return yield* failure("ApprovalUncertain");

  const completion = yield* client.appProviderAuthentication
    .complete({ params, payload: { ...proof, returnProof: returnProof.value } })
    .pipe(whenAdmitted(pairing), Effect.catch(refusedOrUncertain));

  return recoveryCodeOf(completion);
});

export const approveWithProvider = Effect.fn("approveWithProvider")(function* (
  attempt: ProviderAttempt,
  pairing: StartedBrowserLoginPairing
): Effect.fn.Return<Option.Option<Redacted.Redacted<BackupRecoveryCode>>, SessionFailure> {
  return yield* attempt.provider === "apple"
    ? approveWithApple(attempt, pairing)
    : approveWithSheet({ ...attempt, provider: attempt.provider }, pairing);
});
