import { understoodCategory } from "./sqlite-history";
import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Array as Arr, DateTime, Effect, Option, Schema } from "effect";
import { encodeMoneyAmount } from "~/kernel/money.pure";
import { UtcTimestamp } from "~/kernel/time.pure";
import type {
  PlanningPayment,
  PlanningTransactionFacts,
  PlanningTransactionRange,
} from "~/transactions/transactions-contract";
import type { Transaction } from "~/transactions/model.pure";
import {
  identifiedEffectiveHistoryPage,
  selectedEffectiveHistoryPage,
} from "./effective-transaction";
import { decodeTransactionRow } from "./transaction-history";

const maximumSelection = 128;

const decodeFacts = (rows: ReadonlyArray<unknown>): Option.Option<PlanningTransactionFacts> =>
  Option.map(
    Option.all(rows.slice(0, maximumSelection).map(decodeTransactionRow)),
    (transactions) => ({
      transactions,
      complete: rows.length <= maximumSelection,
    })
  );

const Payments = Schema.Tuple([Schema.String, Schema.String, Schema.String]).pipe(
  Schema.Array,
  Schema.fromJsonString
);

const rangePage = Effect.fn(function* (
  userId: string,
  range: PlanningTransactionRange,
  payments: ReadonlyArray<PlanningPayment>
) {
  return selectedEffectiveHistoryPage({
    userSelection: { sql: "SELECT ? AS userId", params: [userId] },
    taxonomyRevision: true,
    where: `user_id = ? AND occurred_at_ms >= ? AND occurred_at_ms < ? AND (amount, currency, direction) IN (
      SELECT json_extract(value,'$[0]'), json_extract(value,'$[1]'), json_extract(value,'$[2]') FROM json_each(?))`,
    bindings: [
      userId,
      DateTime.toEpochMillis(yield* Schema.decodeEffect(UtcTimestamp)(range.from)),
      DateTime.toEpochMillis(yield* Schema.decodeEffect(UtcTimestamp)(range.through)),
      yield* Schema.encodeEffect(Payments)(
        payments.map(({ money, direction }) => [
          encodeMoneyAmount(money.amount),
          money.currency,
          direction,
        ])
      ),
    ],
    limit: maximumSelection + 1,
  });
});

const localFacts = Effect.fn(function* (page: ReturnType<typeof selectedEffectiveHistoryPage>) {
  const sql = yield* SqliteClient;
  const rows = yield* sql.unsafe(page.sql, page.bindings);

  const facts = rows.every(understoodCategory)
    ? decodeFacts(rows)
    : Option.none<PlanningTransactionFacts>();

  return yield* Effect.fromOption(facts);
});

export const localPlanningRange = Effect.fn(function* (
  user: string,
  range: PlanningTransactionRange,
  payments: ReadonlyArray<PlanningPayment>
) {
  if (payments.length === 0) return { transactions: [], complete: true };

  return yield* localFacts(yield* rangePage(user, range, payments));
});

export const localPlanningReferences = Effect.fn(function* (
  user: string,
  ids: ReadonlyArray<string>
) {
  const pages = yield* Effect.forEach(Arr.chunksOf(ids, maximumSelection), (selection) =>
    localFacts(
      identifiedEffectiveHistoryPage({ userId: user, ids: selection, limit: maximumSelection + 1 })
    )
  );

  return pages.flatMap((found): Transaction[] => [...found.transactions]);
});
