import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { BigDecimal, Clock, Effect, Schema } from "effect";
import { afterAll, expect } from "vitest";
import type { RecurringEdit, RecurringFulfillment, RecurringPlanInput } from "./model.pure";
import { RecurringWorkspace } from "./declarations";
import {
  type NativeSubject,
  category,
  closeSharedNativeRuntimes,
  makeSharedNativeTransactionJourney,
  seedNativePAT,
  sharedNativeTransactionJourney,
} from "~/test-support/financial-user-store.test-fixture";
import {
  native,
  nativeTransactionReadPlatform,
  settledCount,
  userStoreOf,
} from "~/test-support/user-store.test-fixture";

afterAll(closeSharedNativeRuntimes);

const planId = "40000000-0000-4000-8000-000000000123";

const money: typeof RecurringFulfillment.Encoded.money = {
  amount: "9007199254740993.15",
  currency: "USD",
};

const plan: typeof RecurringPlanInput.Encoded = {
  name: "Arriendo",
  kind: "expense",
  currency: "USD",
  amountMode: "fixed",
  money,
  firstDate: "2000-01-31",
  frequency: "monthly",
  timeZone: "America/Bogota",
};

const month = "/recurring-plans?month=2024-02";

const fulfillment: Omit<typeof RecurringFulfillment.Encoded, "transactionId"> = {
  id: "40000000-0000-4000-8000-000000000151",
  planId,
  date: "2024-02-29",
  actualDate: "2024-02-29",
  money,
  settled: true,
};

const read = Effect.fn(function* (response: Response) {
  expect(response.status).toBe(200);

  return (yield* Schema.decodeUnknownEffect(
    Schema.Struct({ data: Schema.toCodecJson(RecurringWorkspace) })
  )(yield* native(() => response.json()))).data;
});

const browserWrite = (
  db: Effect.Success<typeof sharedNativeTransactionJourney>,
  subject: NativeSubject,
  request: { path: string; method: string; body: unknown }
): Effect.Effect<Response> =>
  native(() =>
    db.send(
      new Request("https://api.fidyapp.com" + request.path, {
        method: request.method,
        headers: {
          origin: "https://app.fidyapp.com",
          cookie: "__Host-fidy_session=" + subject.bearer,
          "Fidy-Session-Binding": subject.session,
          "content-type": "application/json",
        },
        body: JSON.stringify(request.body),
      })
    )
  );

const capture = Effect.fn(function* (
  db: Effect.Success<typeof sharedNativeTransactionJourney>,
  subject: NativeSubject
) {
  const result = yield* browserWrite(db, subject, {
    path: "/transactions",
    method: "POST",
    body: {
      money,
      direction: "outflow",
      categoryId: category,
      occurredAt: "2024-02-29T18:00:00Z",
    },
  });

  expect(result.status).toBe(201);

  return (yield* Schema.decodeUnknownEffect(
    Schema.Struct({ data: Schema.Struct({ id: Schema.String }) })
  )(yield* native(() => result.json()))).data.id;
});

const fullWorkspace = Effect.gen(function* () {
  const db = yield* sharedNativeTransactionJourney;
  const [alice] = db.subjects;
  const token = "fin_abcdefgh_" + "2".repeat(43);
  yield* seedNativePAT({
    db,
    userId: alice.user,
    token,
    scopes: ["read", "write"],
    current: yield* Clock.currentTimeMillis,
  });
  yield* native(() =>
    db.exec(
      "INSERT INTO user_documents VALUES(?,'recurring-plan',?,1)",
      alice.user,
      JSON.stringify({ excludedTransactionIds: [], suggestions: [] })
    )
  );
  yield* native(() =>
    db.exec(
      "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i<99) INSERT INTO recurring_plans SELECT ?,printf('40000000-0000-4000-8000-%012d',i),i,'[]',NULL FROM n",
      alice.user
    )
  );
  yield* native(() =>
    db.exec(
      "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i<99) INSERT INTO recurring_plan_revisions SELECT p.user_id,p.id,i,date('2000-01-01',printf('+%d month',i)),json_set(?,'$.name',printf('Renta %d',i)) FROM recurring_plans p CROSS JOIN n WHERE p.user_id=?",
      JSON.stringify(plan),
      alice.user
    )
  );

  return { db, alice, token };
});

const seedMovements = (
  db: Effect.Success<typeof sharedNativeTransactionJourney>,
  owner: string,
  { day, count, varied }: Readonly<{ day: string; count: number; varied: boolean }>
): Effect.Effect<void> =>
  native(() =>
    db.exec(
      `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i<${count - 1}), kind AS (SELECT i,iif(?,i%3,3) AS differs FROM n)
      INSERT INTO transactions(id,user_id,amount,currency,direction,counterparty,category_id,occurred_at_ms,created_at_ms)
      SELECT printf('2%s-0000-4000-8000-%012d',substr(replace(?,'-',''),2),i),?,iif(differs=0,'5',?),iif(differs=1,'COP','USD'),iif(differs=2,'inflow','outflow'),'Arrendador',?,unixepoch(?,'+18 hours')*1000+i,i FROM kind`,
      varied ? 1 : 0,
      day,
      owner,
      money.amount,
      category,
      day
    )
  ).pipe(Effect.asVoid);

const seedPaidPlans = (
  db: Effect.Success<typeof sharedNativeTransactionJourney>,
  owner: string
): Promise<void> =>
  db
    .exec(
      `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i<3999)
      INSERT INTO transactions(id,user_id,amount,currency,direction,category_id,occurred_at_ms,created_at_ms)
      SELECT printf('20000000-0000-4000-8000-%012d',i),?,'100','USD','outflow',?,unixepoch('2010-01-31T18:00:00Z',printf('+%d day',i%365))*1000,i FROM n`,
      owner,
      category
    )
    .then(() =>
      db.exec(
        "INSERT INTO user_documents VALUES(?,'recurring-plan',?,1)",
        owner,
        JSON.stringify({ excludedTransactionIds: [], suggestions: [] })
      )
    )
    .then(() =>
      db.exec(
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i<19) INSERT INTO recurring_plans SELECT ?,printf('40000000-0000-4000-8000-%012d',i),i,'[]',NULL FROM n",
        owner
      )
    )
    .then(() =>
      db.exec(
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i<99) INSERT INTO recurring_plan_revisions SELECT p.user_id,p.id,i,date('2000-01-01',printf('+%d month',i)),? FROM recurring_plans p CROSS JOIN n WHERE p.user_id=?",
        JSON.stringify({ ...plan, money: { amount: "100", currency: "USD" } }),
        owner
      )
    )
    .then(() =>
      db.exec(
        `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i<199), paid AS (SELECT i,date('2010-01-31',printf('+%d day',i)) AS day FROM n)
        INSERT INTO recurring_plan_fulfillments
        SELECT ?,printf('41000000-0000-4000-8000-%012d',i),printf('40000000-0000-4000-8000-%012d',i%20),i,day,day,'100','USD',1,NULL,printf('20000000-0000-4000-8000-%012d',i) FROM paid`,
        owner
      )
    )
    .then(() => undefined);

const takeRowsRead = Effect.fn(function* (
  db: Effect.Success<typeof sharedNativeTransactionJourney>,
  owner: string
) {
  const stores = yield* native(() => db.runtime.getDurableObjectNamespace("USER_STORE", "core"));

  const reply = yield* native(() =>
    stores.getByName(owner).fetch("https://fixture.invalid/rows-read")
  );

  return yield* Schema.decodeUnknownEffect(Schema.Int)(yield* native(() => reply.json()));
});

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  test.effect(
    "fulfills a long-lived plan exactly once after a lost response under current User authority",
    () =>
      Effect.gen(function* () {
        const db = yield* sharedNativeTransactionJourney;
        const [alice] = db.subjects;
        const token = "fin_abcdefgh_" + "5".repeat(43);
        yield* seedNativePAT({
          db,
          userId: alice.user,
          token,
          scopes: ["read", "write"],
          current: yield* Clock.currentTimeMillis,
        });

        const edit = (
          expectedRevision: number,
          change: typeof RecurringEdit.Encoded,
          key: string
        ): Effect.Effect<Response> =>
          native(() =>
            db.send(
              new Request("https://api.fidyapp.com/recurring-plans/edits", {
                method: "POST",
                headers: {
                  authorization: "Bearer " + token,
                  "content-type": "application/json",
                  "Fidy-Retry-Key": key,
                },
                body: JSON.stringify({ expectedRevision, edit: change }),
              })
            )
          );

        expect((yield* read(yield* native(() => db.browser(0, month)))).document.revision).toBe(0);
        expect((yield* edit(0, { kind: "create", id: planId, plan }, "create")).status).toBe(200);

        const fulfill = (): Effect.Effect<Response> =>
          edit(1, { kind: "fulfill", fulfillment }, "lost-fulfillment");

        yield* native(() =>
          db.exec(
            "CREATE TRIGGER refuse_recurring_audit BEFORE INSERT ON audit_entries WHEN NEW.record_type='credential_call' AND NEW.operation='recurringPlans.applyRecurringEdit' BEGIN SELECT RAISE(ABORT,'audit_unavailable'); END"
          )
        );
        expect((yield* fulfill()).status).toBe(503);
        expect(
          yield* native(() =>
            db.exec(
              "SELECT (SELECT count(*) FROM recurring_plan_fulfillments) AS marks,(SELECT count(*) FROM canonical_request_receipts) AS receipts,(SELECT count(*) FROM commercial_allowance_consumptions) AS charges"
            )
          )
        ).toEqual([{ marks: 0, receipts: 1, charges: 1 }]);
        yield* native(() => db.exec("DROP TRIGGER refuse_recurring_audit"));
        const original = yield* fulfill();
        expect(original.status).toBe(200);
        const retained = yield* native(() => original.text());
        const replay = yield* fulfill();
        expect(replay.status).toBe(200);
        expect(yield* native(() => replay.text())).toBe(retained);
        const workspace = yield* read(yield* native(() => db.browser(0, month)));
        expect(workspace.document.revision).toBe(2);
        expect(workspace.document.fulfillments.map(({ id }) => id)).toEqual([fulfillment.id]);
        const actual = workspace.document.fulfillments[0]?.money;
        expect(actual?.currency).toBe(money.currency);
        expect(actual && BigDecimal.format(actual.amount)).toBe(money.amount);
        expect(workspace.occurrences[0]).toMatchObject({
          planId,
          date: fulfillment.date,
          status: "completed",
        });
        expect(
          (yield* read(yield* native(() => db.browser(0, month + "&status=upcoming")))).occurrences
        ).toEqual([]);
        expect(
          yield* native(() =>
            db.exec(
              "SELECT (SELECT count(*) FROM audit_entries WHERE record_type='credential_call' AND operation='recurringPlans.applyRecurringEdit' AND outcome='accepted') AS calls,(SELECT count(*) FROM transactions) AS movements"
            )
          )
        ).toEqual([{ calls: 3, movements: 0 }]);
        expect(workspace.previousMonth).toBe("2023-12");
        expect((yield* read(yield* native(() => db.browser(1, month)))).document.plans).toEqual([]);
        expect(
          yield* native(() =>
            db.exec("SELECT count(*) AS charges FROM commercial_allowance_consumptions")
          )
        ).toEqual([{ charges: 2 }]);
        yield* native(() => db.exec("UPDATE pats SET revoked_at_ms=issued_at_ms"));
        expect((yield* fulfill()).status).toBe(401);
      })
  );
  test.effect(
    "rechecks an associated Effective Transaction and refuses an occurrence from another User",
    () =>
      Effect.gen(function* () {
        const db = yield* sharedNativeTransactionJourney;
        const [alice, bob] = db.subjects;

        const subjectEdit = (
          subject: NativeSubject,
          expectedRevision: number,
          edit: typeof RecurringEdit.Encoded
        ): Effect.Effect<Response> =>
          browserWrite(db, subject, {
            path: "/recurring-plans/edits",
            method: "POST",
            body: { expectedRevision, edit },
          });

        expect((yield* subjectEdit(alice, 0, { kind: "create", id: planId, plan })).status).toBe(
          200
        );
        const foreign = yield* capture(db, bob);
        const own = yield* capture(db, alice);

        const fulfill = (transactionId: string): typeof RecurringEdit.Encoded => ({
          kind: "fulfill",
          fulfillment: { ...fulfillment, transactionId },
        });

        expect((yield* subjectEdit(bob, 0, fulfill(foreign))).status).toBe(400);
        expect((yield* subjectEdit(alice, 1, fulfill(foreign))).status).toBe(400);
        expect((yield* subjectEdit(alice, 1, fulfill(own))).status).toBe(200);
        const current = yield* read(yield* native(() => db.browser(0, month)));
        expect(current.linkedTransactions.map((entry) => entry.id)).toEqual([own]);
        expect(current.occurrences[0]?.status).toBe("completed");
        expect(
          (yield* browserWrite(db, alice, {
            path: "/transactions/" + own,
            method: "PUT",
            body: { expectedRevision: 0, changes: { money: { amount: "11.10", currency: "USD" } } },
          })).status
        ).toBe(200);
        const corrected = yield* read(yield* native(() => db.browser(0, month)));
        expect(corrected.invalidFulfillmentIds).toEqual([fulfillment.id]);
        expect(corrected.occurrences[0]?.status).toBe("unconfirmed");
        expect(corrected.document.revision).toBe(2);
        yield* native(() =>
          db.exec(
            "UPDATE transaction_projection_leaf SET category_revision='unknown-release' WHERE id=?",
            own
          )
        );
        expect((yield* native(() => db.browser(0, month))).status).toBe(503);
        yield* native(() =>
          db.exec("UPDATE web_sessions SET revoked_at_ms=created_at_ms WHERE id=?", alice.session)
        );
        expect((yield* native(() => db.browser(0, month))).status).toBe(401);
      })
  );
  test.effect(
    "edits a plan in a month with more Transactions than one read holds, unless they all could be its payment",
    () =>
      Effect.gen(function* () {
        const db = yield* sharedNativeTransactionJourney;
        const [alice] = db.subjects;
        const rent = { ...plan, counterparty: "Arrendador" };

        const edit = (
          expectedRevision: number,
          change: typeof RecurringEdit.Encoded
        ): Effect.Effect<Response> =>
          browserWrite(db, alice, {
            path: "/recurring-plans/edits",
            method: "POST",
            body: { expectedRevision, edit: change },
          });

        yield* seedMovements(db, alice.user, { day: "2024-02-28", count: 400, varied: true });
        yield* seedMovements(db, alice.user, { day: "2024-02-29", count: 1, varied: false });
        expect((yield* edit(0, { kind: "create", id: planId, plan: rent })).status).toBe(200);
        const viewed = yield* read(yield* native(() => db.browser(0, month)));
        expect(viewed.matchesComplete).toBe(true);
        expect(viewed.occurrences[0]?.status).toBe("completed");

        const pause = { kind: "lifecycle", planId, date: "2026-01-01", action: "pause" } as const;
        const paused = yield* edit(1, pause);
        expect(paused.status).toBe(200);
        expect(
          yield* native(() =>
            db.exec("SELECT local_date,actual_date,automatic FROM recurring_plan_fulfillments")
          )
        ).toEqual([{ local_date: "2024-02-29", actual_date: "2024-02-29", automatic: 1 }]);

        yield* seedMovements(db, alice.user, { day: "2024-03-30", count: 129, varied: false });
        expect((yield* edit(2, { ...pause, action: "resume" })).status).toBe(503);
        expect(
          (yield* read(yield* native(() => db.browser(0, "/recurring-plans?month=2024-03"))))
            .matchesComplete
        ).toBe(false);
      })
  );
  test.effect(
    "returns every supported plan revision and compacts the requested comparison month",
    () =>
      Effect.gen(function* () {
        const { db } = yield* fullWorkspace;

        const full = yield* read(yield* native(() => db.browser(0, month)));
        expect(full.document.plans).toHaveLength(100);
        expect(full.document.plans.every((entry) => entry.revisions.length === 100)).toBe(true);

        const earlier = yield* read(
          yield* native(() => db.browser(0, month + "&previousMonth=2003-02&view=compact"))
        );

        expect(earlier.previousMonth).toBe("2003-01");
        expect(earlier.previous).toHaveLength(100);
        expect(earlier.previous.every((item) => item.plan.name === "Renta 37")).toBe(true);
        expect(earlier.document.plans.every((entry) => entry.revisions.length === 2)).toBe(true);
      })
  );

  test.effect(
    "reads a workspace without work proportional to retained Transactions or to plans times payments",
    () =>
      Effect.gen(function* () {
        const db = yield* makeSharedNativeTransactionJourney(nativeTransactionReadPlatform);
        const owner = db.subjects[0].user;
        yield* native(() => seedPaidPlans(db, owner));

        yield* takeRowsRead(db, owner);
        const workspace = yield* read(yield* native(() => db.browser(0, month + "&view=compact")));
        const rowsRead = yield* takeRowsRead(db, owner);
        expect(workspace.document.fulfillments).toHaveLength(200);
        expect(workspace.invalidFulfillmentIds).toEqual([]);
        expect(rowsRead).toBeGreaterThan(200);
        expect(rowsRead).toBeLessThan(4000);
      })
  );

  test.effect("replays a full-size fulfillment receipt and cleans up its parts", () =>
    Effect.gen(function* () {
      const { db, alice, token } = yield* fullWorkspace;
      const mark = { ...fulfillment, planId: "40000000-0000-4000-8000-000000000099" };

      const fulfill = (): Effect.Effect<Response> =>
        native(() =>
          db.send(
            new Request("https://api.fidyapp.com/recurring-plans/edits", {
              method: "POST",
              headers: {
                authorization: "Bearer " + token,
                "content-type": "application/json",
                "Fidy-Retry-Key": "large-fulfillment",
              },
              body: JSON.stringify({
                expectedRevision: 1,
                edit: { kind: "fulfill", fulfillment: mark },
              }),
            })
          )
        );

      const committed = yield* fulfill();
      expect(committed.status).toBe(200);
      const body = yield* native(() => committed.text());
      expect(body.length).toBeGreaterThan(2_097_152);
      expect(
        yield* native(() =>
          db.exec(
            "SELECT min(length(part)>0 AND length(CAST(part AS BLOB))<1000000) AS bounded FROM canonical_receipt_parts"
          )
        )
      ).toEqual([{ bounded: 1 }]);
      const replay = yield* fulfill();
      expect(replay.status).toBe(200);
      expect(yield* native(() => replay.text())).toBe(body);

      yield* native(() => db.exec("UPDATE canonical_request_receipts SET accepted_at_ms=0"));
      expect((yield* native(() => db.checkWork(alice.user))).status).toBe(204);
      yield* settledCount(0)(
        yield* userStoreOf(db.runtime)(alice.user),
        "SELECT 1 FROM canonical_receipt_parts LIMIT 1"
      );
      expect(
        yield* native(() => db.exec("SELECT count(*) AS receipts FROM canonical_request_receipts"))
      ).toEqual([{ receipts: 0 }]);
      expect((yield* fulfill()).status).toBe(400);
      expect(
        yield* native(() => db.exec("SELECT count(*) AS marks FROM recurring_plan_fulfillments"))
      ).toEqual([{ marks: 1 }]);
    })
  );

  test.effect("replays a full-size atomic batch receipt", () =>
    Effect.gen(function* () {
      const { db, token } = yield* fullWorkspace;
      const mark = { ...fulfillment, planId: "40000000-0000-4000-8000-000000000099" };

      const batch = (): Effect.Effect<Response> =>
        native(() =>
          db.send(
            new Request("https://api.fidyapp.com/operations/atomic-batch", {
              method: "POST",
              headers: {
                authorization: "Bearer " + token,
                "content-type": "application/json",
                "Fidy-Retry-Key": "large-batch",
              },
              body: JSON.stringify({
                calls: [
                  {
                    callId: mark.id,
                    operation: "recurringPlans.applyRecurringEdit",
                    input: {
                      payload: {
                        expectedRevision: 1,
                        edit: {
                          kind: "fulfill",
                          fulfillment: {
                            ...mark,
                            id: "40000000-0000-4000-8000-000000000152",
                            date: "2024-03-31",
                            actualDate: "2024-03-31",
                          },
                        },
                      },
                    },
                  },
                ],
              }),
            })
          )
        );

      const accepted = yield* batch();
      expect(accepted.status).toBe(200);
      const original = yield* native(() => accepted.text());
      expect(original.length).toBeGreaterThan(2_097_152);
      const recovered = yield* batch();
      expect(recovered.status).toBe(200);
      expect(yield* native(() => recovered.text())).toBe(original);
    })
  );
});
