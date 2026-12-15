import { CurrentOAuthInvocation } from "~/oauth-agents/oauth-agents-contract";
import { recurringDiscoveryIntervalMs } from "~/recurring/recurring-contract";
import type { Category } from "~/categories/model.pure";
import type { LocalMutationResult } from "~/canonical-admission/canonical-admission-contract";
import { preserveStoreAlarm } from "~/runtime/sqlite/sqlite";
import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import {
  dashboardListStatement,
  decodeDashboardTransactions,
} from "~/transactions/internal/dashboard-query";
import {
  type DashboardTransactionList,
  TransactionAggregatesUnavailable,
} from "./transactions-contract";
import { TransactionId } from "./model.pure";
import {
  correctLocalTransaction,
  deleteLocalTransaction,
  deleteLocalTransaction as deleteNative,
  inspectLocalTransaction,
  missingLocalTransaction,
  prepareLocalDeletion as prepareDeletionInStore,
  prepareLocalCorrection as prepareNativeCorrection,
  prepareLocalPair as preparePair,
  reconcileLocalTransactions,
} from "~/transactions/internal/sqlite-corrections";
import type { CatalogOperation } from "~/canonical-catalog/declarations";
import {
  canonicalAdmissionUnavailable,
  runLocalMutation,
} from "~/canonical-admission/canonical-admission";
import { rawPathId } from "~/http/http";
import {
  captureLocalTransaction,
  captureLocalTransaction as captureNative,
  prepareConnectionMovement as prepareBankCapture,
  prepareLocalCapture as prepareNativeCapture,
  prepareSourcedCapture as prepareNativeSourcedCapture,
} from "~/transactions/internal/sqlite-capture";
import {
  readLocalTransactionPage as nativeReadLocalTransactionPage,
  readUserHistory as readLocalHistory,
  readLocalTransactionPage,
  readUserHistory,
} from "~/transactions/internal/sqlite-history";
import {
  readLocalTransactionAggregate as localAggregate,
  readLocalRequestTotals,
} from "~/transactions/internal/sqlite-aggregate";
import type { UserId } from "~/identity/model.pure";
import { type Cause, DateTime, Effect, Option, Schema } from "effect";
import {
  localProjectionRange,
  localProjectionReady,
} from "~/transactions/internal/dashboard-projection";
import {
  correctionInput,
  correctionInput as ownerCorrectionInput,
} from "~/transactions/internal/transaction-corrections";
import {
  transactionPairInput as ownerTransactionPairInput,
  transactionPairInput,
} from "~/transactions/internal/transaction-reconciliation";
import {
  transactionInput as ownerTransactionInput,
  transactionInput,
} from "~/transactions/internal/transaction-input";
import { readPrivacyPage } from "~/transactions/internal/sqlite-privacy";
import * as planningFacts from "~/transactions/internal/planning-read";
import type { StoreAlarm } from "~/runtime/sqlite/sqlite-contract";
import { localFactPage, localFactSnapshot } from "~/transactions/internal/recurring-query";

export { readPrivacyPage as readScopedPrivacyPage } from "~/transactions/internal/sqlite-privacy";

export {
  readLocalTransactionAggregate,
  readLocalTransactionTotals,
} from "~/transactions/internal/sqlite-aggregate";

export {
  localPlanningRange as readLocalPlanningRange,
  localPlanningReferences as readLocalPlanningReferences,
} from "~/transactions/internal/planning-read";

export {
  localFactSnapshot as readLocalFactSnapshot,
  localFactPage as readLocalFactPage,
} from "~/transactions/internal/recurring-query";

export {
  prepareLocalCapture,
  prepareSourcedCapture,
  prepareConnectionMovement,
} from "~/transactions/internal/sqlite-capture";

export {
  prepareLocalCorrection,
  prepareLocalPair,
  prepareLocalDeletion,
  inspectLocalTransaction as readAddressedLocalTransaction,
} from "~/transactions/internal/sqlite-corrections";

export {
  readUserHistory,
  correctionInput,
  transactionPairInput,
  transactionInput,
  captureLocalTransaction,
  deleteLocalTransaction,
  readLocalTransactionPage,
};

export * from "./transactions-contract";

const PlanningMonthRow = Schema.Struct({
  month: Schema.String.check(Schema.isPattern(/^20[0-9]{2}-(?:0[1-9]|1[0-2])$/u)),
});

const maximumMonths = 1200;

export const isLocalTransactionOperation = (id: string): boolean =>
  [
    "transactions.createTransaction",
    "transactions.searchTransactions",
    "transactions.summarizeTransactions",
    "transactions.listTransactions",
    "transactions.updateTransaction",
    "transactions.deleteTransaction",
    "transactions.getTransaction",
    "transactions.linkTransactions",
    "transactions.unlinkTransactions",
  ].includes(id);

type LocalTransactionRequest = Readonly<{
  storage: DurableObjectStorage;
  request: Request;
  operation: CatalogOperation;
  owns: (userId: string) => boolean;
}>;

const historyResponse = Effect.fn(function* (unit: LocalTransactionRequest) {
  return yield* Option.isSome(yield* CurrentOAuthInvocation) ||
  unit.request.headers.has("authorization")
    ? runLocalMutation({
        ...unit,
        input: Effect.succeedSome(unit.request),
        work: readLocalTransactionPage,
      })
    : readUserHistory(unit.request, unit.owns);
});

const wakeForFacts = <A, E>(
  storage: DurableObjectStorage,
  work: (
    input: A,
    user: UserId,
    current: number
  ) => Effect.Effect<LocalMutationResult, E, SqliteClient | StoreAlarm>
): ((
  input: A,
  user: UserId,
  current: number
) => Effect.Effect<LocalMutationResult, E | Cause.UnknownError, SqliteClient | StoreAlarm>) =>
  Effect.fn(function* (input: A, user: UserId, current: number) {
    const outcome = yield* work(input, user, current);

    yield* preserveStoreAlarm(storage, current + recurringDiscoveryIntervalMs);

    return outcome;
  });

const dispatchTransaction = Effect.fn(function* (unit: LocalTransactionRequest) {
  const { request, operation } = unit;
  const id = rawPathId({ request });

  const target = Effect.fromOption(
    Option.map(Schema.decodeOption(TransactionId)(id), () => id),
    () => missingLocalTransaction()
  );

  const update = (
    target: string
  ): Effect.Effect<Option.Option<Parameters<typeof correctLocalTransaction>[0]>> =>
    correctionInput(request).pipe(
      Effect.map((input) => Option.map(input, (input) => ({ id: target, input })))
    );

  switch (operation.id) {
    case "transactions.createTransaction":
      return yield* runLocalMutation({
        ...unit,
        input: transactionInput(request),
        work: wakeForFacts(unit.storage, captureLocalTransaction),
      });
    case "transactions.updateTransaction":
      return yield* runLocalMutation({
        ...unit,
        input: target.pipe(Effect.flatMap(update)),
        work: wakeForFacts(unit.storage, correctLocalTransaction),
      });
    case "transactions.deleteTransaction":
      return yield* runLocalMutation({
        ...unit,
        input: target.pipe(Effect.asSome),
        work: wakeForFacts(unit.storage, deleteLocalTransaction),
      });
    case "transactions.summarizeTransactions":
      return yield* runLocalMutation({
        ...unit,
        input: Effect.succeedSome(request),
        work: readLocalRequestTotals,
      });
    case "transactions.getTransaction":
      return yield* runLocalMutation({
        ...unit,
        input: target.pipe(Effect.asSome),
        work: inspectLocalTransaction,
      });
    case "transactions.linkTransactions":
    case "transactions.unlinkTransactions": {
      const link = operation.id === "transactions.linkTransactions";

      return yield* runLocalMutation({
        ...unit,
        input: transactionPairInput(request).pipe(
          Effect.map(Option.map((input) => ({ input, link })))
        ),
        work: wakeForFacts(unit.storage, reconcileLocalTransactions),
      });
    }

    default:
      return new Response(null, { status: 404 });
  }
});

export const dispatchLocalTransaction = Effect.fn(
  function* (unit: LocalTransactionRequest) {
    if (
      ["transactions.listTransactions", "transactions.searchTransactions"].includes(
        unit.operation.id
      )
    ) {
      return yield* historyResponse(unit);
    }

    return yield* dispatchTransaction(unit);
  },
  Effect.tapCause(Effect.logDebug),
  Effect.catchCause(() => Effect.succeed(canonicalAdmissionUnavailable()))
);

export const readLocalDashboardTransactions = Effect.fn(function* (
  user: UserId,
  input: Readonly<{
    lists: ReadonlyArray<DashboardTransactionList>;
    ranges: ReadonlyArray<Readonly<{ from: number; toExclusive: number }>>;
    categories: ReadonlyArray<Category>;
  }>
) {
  const sql = yield* SqliteClient;

  if (!(yield* localProjectionReady(user))) return yield* new TransactionAggregatesUnavailable();

  const lists = yield* Effect.forEach(
    input.lists,
    Effect.fnUntraced(function* (list) {
      const query = dashboardListStatement({ userId: user, ...list });
      const rows = yield* sql.unsafe(query.sql, query.params);

      return yield* Effect.fromOption(
        decodeDashboardTransactions({ rows, categories: input.categories }),
        () => new TransactionAggregatesUnavailable()
      );
    })
  );

  const ranges = yield* Effect.forEach(input.ranges, (range) =>
    localProjectionRange(user, range.from, range.toExclusive)
  );

  return { lists, ranges };
});

export const readLocalPlanningMonths = Effect.fn(function* (
  user: string,
  from: string,
  through: string
) {
  const sql = yield* SqliteClient;

  const rows =
    yield* sql`SELECT DISTINCT substr(occurred_at,1,7) AS month FROM transaction_effective_source WHERE user_id=${user} AND occurred_at_ms>=${DateTime.makeUnsafe(from).epochMilliseconds} AND occurred_at_ms<${DateTime.makeUnsafe(through).epochMilliseconds} ORDER BY month LIMIT 1201`;

  const decoded = yield* Schema.decodeUnknownEffect(Schema.Array(PlanningMonthRow))(rows);

  return decoded.length <= maximumMonths
    ? Option.some(decoded.map((row) => row.month))
    : Option.none<ReadonlyArray<string>>();
});
