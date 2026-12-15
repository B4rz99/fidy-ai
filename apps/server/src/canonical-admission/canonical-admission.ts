import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import type { StoreAlarm } from "~/runtime/sqlite/sqlite-contract";

import { withStoreCapacity } from "~/runtime/sqlite/sqlite";
import { attachStanding as standingResponse } from "~/canonical-admission/internal/responses";
import { repairReceiptAlarm as inspectReceipts } from "~/canonical-admission/internal/local-mutation";
import {
  type CanonicalAdmissionFailure,
  type CanonicalAdmissionUnavailable,
  type CanonicalWireOutcome,
  type LocalMutationPlan,
  type LocalMutationResult,
  type LocalMutationTransaction,
  isCanonicalRejection,
} from "./canonical-admission-contract";
import { admissionFailure, encodeRejection } from "~/canonical-admission/internal/rejection";
import { Effect, Option } from "effect";
import { type QuotaStatus } from "~/quotas/model.pure";

export { encodeRejection as encodeLocalRejection } from "~/canonical-admission/internal/rejection";

export {
  canonicalAdmissionUnavailable,
  noAuthority,
  rateLimited,
} from "~/canonical-admission/internal/responses";

export { admissionFailure };

export {
  runLocalMutation,
  admitLocalRequest,
  sweepLocalReceipts,
  sweepReceiptWork as recoverLocalReceipts,
  localPreparationSubject,
  isNativeAccountQuery,
  readNativeAccountQuery,
  externalRead as dispatchNativeExternalRead,
} from "~/canonical-admission/internal/local-mutation";

export { runLocalBatch } from "~/canonical-admission/internal/local-batch";

export { localCanonicalArguments } from "~/canonical-admission/internal/request-input";

export { prepareHostedBatch } from "~/canonical-admission/internal/local-hosted-batch";

const attachStanding = (response: Response, status: QuotaStatus, current: number): Response =>
  standingResponse({ response, status, current });

export const attachCanonicalStanding = ({
  response,
  status,
  current,
}: Readonly<{ response: Response; status: QuotaStatus; current: number }>): Response =>
  attachStanding(response, status, current);

type LocalWrite<E> = {
  targets: ReadonlyArray<string>;
  commit: Effect.Effect<LocalMutationResult, E, SqliteClient | StoreAlarm>;
};

const localPlan = <E, Failure = never>(
  write:
    | LocalWrite<E>
    | (LocalWrite<E> & { premises: ReadonlyArray<string> })
    | (LocalWrite<E> & {
        review: Effect.Effect<
          { effect: string; revision: string },
          Failure,
          SqliteClient | StoreAlarm
        >;
      }),
  transaction: LocalMutationTransaction
): LocalMutationPlan => ({
  removedTarget: Option.none(),
  premises: "premises" in write ? write.premises : [],
  targets: write.targets,
  transaction,
  review:
    "review" in write
      ? Option.some(write.review.pipe(Effect.mapError(admissionFailure)))
      : Option.none(),
  commit: write.commit.pipe(Effect.mapError(admissionFailure)),
});

export const prepareLocalWrite = <E, Failure = never>(
  write:
    | LocalWrite<E>
    | (LocalWrite<E> & { premises: ReadonlyArray<string> })
    | (LocalWrite<E> & {
        review: Effect.Effect<
          { effect: string; revision: string },
          Failure,
          SqliteClient | StoreAlarm
        >;
      })
): LocalMutationPlan => localPlan(write, "caller");

export const prepareLocalRead = <E, Failure = never>(
  write:
    | LocalWrite<E>
    | (LocalWrite<E> & { premises: ReadonlyArray<string> })
    | (LocalWrite<E> & {
        review: Effect.Effect<
          { effect: string; revision: string },
          Failure,
          SqliteClient | StoreAlarm
        >;
      })
): LocalMutationPlan => localPlan(write, "none");

export const commitLocalPlan = (
  preparation: LocalMutationPlan
): Effect.Effect<LocalMutationResult, CanonicalAdmissionFailure, SqliteClient | StoreAlarm> => {
  if (preparation.transaction !== "caller") return preparation.commit;

  return Effect.gen(function* () {
    const sql = yield* SqliteClient;

    return yield* sql.withTransaction(preparation.commit).pipe(Effect.mapError(admissionFailure));
  });
};

export const settleLocalPlan = (
  preparation: LocalMutationPlan
): Effect.Effect<CanonicalWireOutcome, CanonicalAdmissionUnavailable, SqliteClient | StoreAlarm> =>
  commitLocalPlan(preparation).pipe(
    Effect.catchIf(isCanonicalRejection, (rejection) => Effect.succeed(encodeRejection(rejection)))
  );

export const repairReceiptAlarm = Effect.fnUntraced(function* (
  current: number,
  storage: DurableObjectStorage
) {
  return yield* withStoreCapacity("required")(inspectReceipts(current, storage));
});
