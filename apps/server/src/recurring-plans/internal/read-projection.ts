import { DateTime, Effect, Schema } from "effect";
import type { OwnedStatement } from "~/owner-write/declarations";
import type { RecurringWorkspaceQuery } from "~/recurring-plans/declarations";
import { readLocalCompactProjection, readLocalDocument } from "./store";

export const workspaceMonths = (
  query: typeof RecurringWorkspaceQuery.Type
): ReadonlyArray<string> => {
  const prior = query.previousMonth ?? monthOffset(query.month, -1);

  return [
    ...new Set(
      [prior, query.month].flatMap((month) =>
        [-1, 0, 1].map((offset) => monthOffset(month, offset))
      )
    ),
  ].sort();
};

const monthLength = 7;

const monthOffset = (month: string, offset: number): string =>
  DateTime.makeUnsafe(`${month}-01`)
    .pipe(DateTime.add({ months: offset }), DateTime.formatIsoDateUtc)
    .slice(0, monthLength);

const revisionSelection = (
  users: OwnedStatement,
  months: ReadonlyArray<string>,
  now: DateTime.Utc
): OwnedStatement => {
  const windows = months.map((month) => ({
    from: `${month}-01`,
    through: `${monthOffset(month, 1)}-01`,
  }));

  windows.push({
    from: now.pipe(DateTime.subtract({ days: 1 }), DateTime.formatIsoDateUtc),
    through: now.pipe(DateTime.add({ days: 2 }), DateTime.formatIsoDateUtc),
  });

  const point = (kind: "MIN" | "MAX", condition: string): string =>
    `(SELECT ${kind}(r.from_date) FROM recurring_plan_revisions r WHERE r.user_id=p.user_id AND r.plan_id=p.id ${condition})`;

  return {
    sql: `WITH owner AS MATERIALIZED (${users.sql}), windows AS (
    SELECT json_extract(value,'$.from') lo,json_extract(value,'$.through') hi FROM json_each(?)
  ), plans AS MATERIALIZED (SELECT user_id,id FROM recurring_plans WHERE user_id=(SELECT userId FROM owner)), marks AS (
    SELECT user_id,plan_id AS id,local_date FROM recurring_plan_fulfillments WHERE user_id=(SELECT userId FROM owner)
    UNION SELECT user_id,plan_id,local_date FROM recurring_plan_exceptions WHERE user_id=(SELECT userId FROM owner)
  ), needed AS (
    SELECT p.user_id,p.id AS plan_id,j.value AS from_date FROM plans p
      JOIN json_each(json_array(${point("MIN", "")},${point("MAX", "")})) j
    UNION SELECT p.user_id,p.id,${point("MAX", "AND r.from_date<=w.lo")} FROM plans p CROSS JOIN windows w
    UNION SELECT r.user_id,r.plan_id,r.from_date FROM plans p CROSS JOIN windows w
      CROSS JOIN recurring_plan_revisions r ON r.user_id=p.user_id AND r.plan_id=p.id AND r.from_date>=w.lo AND r.from_date<w.hi
    UNION SELECT p.user_id,p.id,${point("MAX", "AND r.from_date<=p.local_date")} FROM marks p
  ) SELECT json_object('planId',r.plan_id,'position',r.position,'from',r.from_date,'plan',json(r.plan_json)) AS body
    FROM needed n CROSS JOIN recurring_plan_revisions r ON r.user_id=n.user_id AND r.plan_id=n.plan_id AND r.from_date=n.from_date
    ORDER BY r.position LIMIT 10001`,
    params: [
      ...users.params,
      Schema.encodeSync(
        Schema.Struct({ from: Schema.String, through: Schema.String }).pipe(
          Schema.Array,
          Schema.fromJsonString
        )
      )(windows),
    ],
  };
};

export const localWorkspaceProjection = Effect.fn(function* (
  user: string,
  query: typeof RecurringWorkspaceQuery.Type,
  now: DateTime.Utc
) {
  const months = workspaceMonths(query);

  if (query.view === "compact") {
    const revisions = revisionSelection({ sql: "SELECT ? AS userId", params: [user] }, months, now);
    const projection = yield* readLocalCompactProjection(user, revisions, now);

    return { ...projection, months };
  }

  const document = yield* readLocalDocument(user);

  return { schedule: document, editing: document, months };
});
