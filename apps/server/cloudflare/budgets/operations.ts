import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { detectLocalThresholds } from "./internal/native-thresholds";
import { CanonicalAdmissionUnavailable } from "../canonical-admission/contract";
import { preserveStoreAlarm } from "../runtime/sqlite/operations";

import { budgetUnavailable, plannedBudgets } from "./internal/sqlite-planning";
import { BudgetMonth } from "../../src/core/budgets/contract";
import { DateTime, Effect, Option, Schema } from "effect";
import { type UserId } from "../../src/core/identity/contract";

export { dispatchLocalBudget, isLocalBudgetOperation } from "./internal/sqlite-dispatch";

export { prepareLocalBudget, prepareLocalBudgetDeletion } from "./internal/sqlite-planning";

export { queryLocalBudget as readLocalBudget } from "./internal/sqlite-workspace";

export const readLocalBudgetCaps = Effect.fn(function* (userId: UserId, month: string) {
  if (!Schema.is(BudgetMonth)(month)) return yield* budgetUnavailable();

  return (yield* plannedBudgets(userId, Option.some(month), Option.none())).budgets;
});

export const retainLocalBudgetThresholds = Effect.fn(
  function* (user: UserId, current: number, storage: DurableObjectStorage) {
    const thresholds = yield* detectLocalThresholds(user, DateTime.makeUnsafe(current));
    const sql = yield* SqliteClient;

    const pendingOffer =
      yield* sql`SELECT 1 FROM category_opportunities WHERE user_id=${user} AND kind='budget-threshold' AND next_ms<=${current}`;

    if (thresholds || pendingOffer.length > 0) {
      yield* preserveStoreAlarm(storage, current);
    }
  },
  Effect.mapError((cause) => new CanonicalAdmissionUnavailable({ cause }))
);
