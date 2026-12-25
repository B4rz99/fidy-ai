import { Schema } from "effect";
import type { OwnedStatement } from "~/owner-write/declarations";

type BoundStatement = Readonly<{
  sql: string;
  bindings: ReadonlyArray<string | number | Uint8Array>;
}>;

export type EffectiveTransactionRelation = Readonly<{
  sql: string;
  bindings: ReadonlyArray<string>;
}>;

const relationFor = (
  userSql: string,
  bindings: ReadonlyArray<string>
): EffectiveTransactionRelation => ({
  sql: `linked_decision AS (SELECT user_id, first_transaction_id, second_transaction_id,
      visible_transaction_id FROM transaction_reconciliation_decisions
      WHERE user_id = ${userSql} AND state = 'linked'),
    linked_member AS (SELECT decision.first_transaction_id, decision.second_transaction_id,
      retained.id FROM linked_decision decision JOIN transactions retained
        INDEXED BY sqlite_autoindex_transactions_2
        ON retained.user_id = decision.user_id
        AND retained.id IN (decision.first_transaction_id, decision.second_transaction_id)),
    effective_transaction AS (SELECT * FROM transaction_effective_source WHERE user_id = ${userSql})`,
  bindings: [...bindings, ...bindings],
});

export const effectiveTransactionRelation = (userId: string): EffectiveTransactionRelation =>
  relationFor("?", [userId]);

type HistoryFilters = Readonly<{
  where: string;
  bindings: ReadonlyArray<string | number | Uint8Array>;
  limit: number;
}>;

type LeafSelection = Readonly<{ source: string }> & Pick<HistoryFilters, "where" | "bindings">;

const ordinaryPresentation = [
  "user_id",
  "id",
  "amount",
  "currency",
  "direction",
  "counterparty",
  "category_id",
  "notes",
  "occurred_at",
  "created_at",
  "revision",
]
  .map((field) =>
    field === "occurred_at" || field === "created_at"
      ? `strftime('%Y-%m-%dT%H:%M:%fZ',${field}_ms/1000.0,'unixepoch') AS ${field}`
      : field
  )
  .join(", ");

const historyPage = ({
  userSql,
  userBindings,
  prefix,
  where,
  bindings,
  limit,
  taxonomyRevision,
  leaf = { source: "transaction_projection_leaf", where, bindings },
}: HistoryFilters &
  Partial<Readonly<{ leaf: LeafSelection }>> &
  Readonly<{
    taxonomyRevision: boolean;
    userSql: string;
    userBindings: ReadonlyArray<string>;
    prefix: OwnedStatement;
  }>): BoundStatement => {
  const presentation = taxonomyRevision
    ? ordinaryPresentation + ", category_revision"
    : ordinaryPresentation;

  const relation = relationFor(userSql, userBindings);
  const ordered = `ORDER BY occurred_at_ms DESC, created_at_ms DESC, id DESC LIMIT ${limit}`;

  return {
    sql: `WITH ${prefix.sql}readiness AS MATERIALIZED (SELECT EXISTS (
        SELECT 1 FROM transaction_projection_state
        WHERE user_id = ${userSql} AND version = 1 AND readiness = 'ready') AS available),
      ${relation.sql},
      repair_page AS (
        SELECT ${presentation}, occurred_at_ms, created_at_ms FROM effective_transaction
        WHERE (${where}) ORDER BY occurred_at_ms DESC, created_at_ms DESC, id DESC
        LIMIT CASE WHEN (SELECT available FROM readiness) THEN 0 ELSE ${limit} END)
      SELECT ${presentation}, occurred_at_ms, created_at_ms
        FROM ${leaf.source}
        WHERE user_id = CASE WHEN (SELECT available FROM readiness) THEN ${userSql} END
          AND (${leaf.where})
      UNION ALL
      SELECT * FROM repair_page
      ${ordered}`,
    bindings: [
      ...prefix.params,
      ...userBindings,
      ...relation.bindings,
      ...bindings,
      ...userBindings,
      ...leaf.bindings,
    ],
  };
};

export const effectiveHistoryPage = ({
  userId,
  ...filters
}: HistoryFilters & Readonly<{ userId: string }>): ReturnType<typeof historyPage> =>
  historyPage({
    ...filters,
    taxonomyRevision: false,
    userSql: "?",
    userBindings: [userId],
    prefix: { sql: "", params: [] },
  });

const selectedUser = "(SELECT userId FROM transaction_history_user)";

export const selectedEffectiveHistoryPage = ({
  userSelection,
  ...filters
}: HistoryFilters &
  Readonly<{ userSelection: OwnedStatement }> &
  Partial<Readonly<{ taxonomyRevision: boolean }>>): ReturnType<typeof historyPage> =>
  historyPage({
    ...filters,
    taxonomyRevision: filters.taxonomyRevision === true,
    userSql: selectedUser,
    userBindings: [],
    prefix: {
      sql: `transaction_history_user AS (${userSelection.sql}), `,
      params: userSelection.params,
    },
  });

export const identifiedEffectiveHistoryPage = ({
  userId,
  ids,
  limit,
}: Readonly<{ userId: string; ids: ReadonlyArray<string>; limit: number }>): ReturnType<
  typeof historyPage
> =>
  historyPage({
    where: `user_id = ${selectedUser} AND id IN (SELECT selected_id FROM selected_identity)`,
    bindings: [],
    limit,
    taxonomyRevision: true,
    userSql: selectedUser,
    userBindings: [],
    prefix: {
      sql: `transaction_history_user AS (SELECT ? AS userId),
      selected_identity AS (SELECT DISTINCT value AS selected_id FROM json_each(?)), `,
      params: [
        userId,
        Schema.encodeSync(Schema.String.pipe(Schema.Array, Schema.fromJsonString))(ids),
      ],
    },
    leaf: {
      source: "selected_identity CROSS JOIN transaction_projection_leaf",
      where: "id = selected_id",
      bindings: [],
    },
  });
