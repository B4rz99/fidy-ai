import {
  AppProviderReturnProof,
  type BackupRecoveryCode,
  type StartedBrowserLoginPairing,
  appProviderPaths,
  appProviderReturnParameter,
  appProviderTicketParameter,
} from "@fidy/server/client";
import { Effect, Option, Predicate, Redacted, Schema } from "effect";
import { SessionFailure } from "@/session/contract";
import type { AppLoginClient } from "@/session/pairing";
import { failureDiagnostic } from "@/transport/diagnostics";
import { retryLimited } from "@/transport/limits";
import type { AttemptIntent, Provider, ProviderSheet, SheetOutcome } from "./contract";

export type ProviderAttempt = AttemptIntent &
  Readonly<{
    client: AppLoginClient;
    apiOrigin: string;
    sheet: ProviderSheet["Service"];
    provider: Provider;
  }>;

const failure = (reason: SessionFailure["reason"]): SessionFailure =>
  SessionFailure.make({ reason });

const logged =
  (message: string, reason: SessionFailure["reason"]) =>
  (cause: unknown): Effect.Effect<never, SessionFailure> =>
    Effect.logWarning(message, failureDiagnostic(cause)).pipe(
      Effect.andThen(Effect.fail(failure(reason)))
    );

const isInvalid = Schema.is(Schema.Struct({ status: Schema.Literal("invalid") }));

const authorizeUrl = (
  { apiOrigin, provider }: ProviderAttempt,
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

export const approveWithProvider = Effect.fn("approveWithProvider")(function* (
  attempt: ProviderAttempt,
  pairing: StartedBrowserLoginPairing
): Effect.fn.Return<Option.Option<Redacted.Redacted<BackupRecoveryCode>>, SessionFailure> {
  const { client, provider, sheet } = attempt;

  const proof = {
    pairingId: pairing.pairingId,
    privateVerifier: Redacted.value(pairing.privateVerifier),
  };

  const params = { provider };

  const { ticket } = yield* client.appProviderAuthentication
    .start({
      params,
      payload:
        attempt.intent === "signup"
          ? { ...proof, intent: attempt.intent, consentRevision: attempt.consentRevision }
          : { ...proof, intent: attempt.intent },
    })
    .pipe(
      retryLimited,
      Effect.catch(logged("Provider authentication did not start", "Unavailable"))
    );

  const outcome = yield* sheet
    .open(authorizeUrl(attempt, ticket))
    .pipe(Effect.catch(logged("The provider sheet did not open", "Unavailable")));

  const { status } = yield* client.appProviderAuthentication
    .status({ params, payload: proof })
    .pipe(
      retryLimited,
      Effect.catch(logged("Provider authentication status was not read", "ApprovalUncertain"))
    );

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
    .pipe(
      retryLimited,
      Effect.catch((cause) =>
        isInvalid(cause)
          ? Effect.fail(failure("ApprovalRefused"))
          : logged("Provider authentication did not complete", "ApprovalUncertain")(cause)
      )
    );

  return completion.status === "created"
    ? Option.some(completion.backupRecoveryCode)
    : Option.none();
});
