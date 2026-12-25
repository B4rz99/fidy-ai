import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { DateTime, Effect, Fiber, Schema } from "effect";
import { expect } from "vitest";
import { alice, category } from "~/test-support/financial-user-store.test-fixture";
import { native, settledRows } from "~/test-support/user-store.test-fixture";
import { CanonicalOperationId } from "~/canonical-operations/model.pure";
import {
  AgentIteration,
  CanonicalToolCallEntry,
  CanonicalToolResultEntry,
  ToolCallId,
  ToolSucceeded,
  TranscriptEntry,
  TranscriptEntryId,
  TranscriptTurnId,
} from "./model.pure";
import { journey } from "./turn-journey.test-fixture";

const dayMs = 86400000;

const compactionJourney = Effect.fn(function* () {
  const { db, post, provider, user, start, proposal, now } = yield* journey();
  const midnight = (Math.floor(now / dayMs) + 1) * dayMs;

  const providerCalls = (mode?: string): Effect.Effect<{ readonly calls: number }> =>
    native(() =>
      provider
        .fetch(
          "https://fixture.invalid/compaction",
          mode === undefined ? {} : { method: "POST", body: mode }
        )
        .then((response) => response.json())
        .then(Schema.decodeUnknownSync(Schema.Struct({ calls: Schema.Int })))
    );

  const owner = (path: string): Effect.Effect<Pick<Response, "status">> =>
    native(() => user.fetch("https://fixture.invalid/" + path));

  const clock = Effect.fn(function* (instant: number) {
    yield* owner("set-opportunity-clock?now=" + instant);
  });

  yield* owner("hold-alarm");
  yield* native(() => provider.fetch("https://fixture.invalid/release"));
  yield* native(() => db.exec("UPDATE web_sessions SET idle_expires_at_ms=?", midnight + 3600000));

  const deliver = Effect.fn(function* (turnId: string) {
    const visible = yield* proposal(turnId);
    expect((yield* post("/delivery", { turnId, receipt: visible.receipt })).status).toBe(200);
  });

  const run = Effect.fn(function* (instant: number) {
    const id = yield* start();
    expect((yield* owner("clocked-alarm?now=" + instant)).status).toBe(204);
    yield* deliver(id);

    return id;
  });

  const seed = Effect.fn(function* (id: string, text = "Registro", entries = 80) {
    yield* native(() =>
      db.exec(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?) INSERT INTO hosted_transcript(session_id,turn_id,entry_json) SELECT t.session_id,t.id,json_object('_tag','UserTranscriptEntry','id',printf('90000000-0000-4000-8000-%012d',i),'turnId',t.id,'occurredAt','2026-09-01T10:00:00.000Z','text',?) FROM n JOIN hosted_turns t ON t.id=?",
        entries,
        text,
        id
      )
    );
    yield* native(() =>
      db.exec(
        "UPDATE hosted_agent_sessions SET compacted_text='Resumen previo' WHERE id=(SELECT session_id FROM hosted_turns WHERE id=?)",
        id
      )
    );
  });

  const history = (turn: string): Effect.Effect<Awaited<ReturnType<typeof db.exec>>> =>
    native(() =>
      db.exec(
        "SELECT sequence,entry_json FROM hosted_transcript WHERE turn_id=? ORDER BY sequence",
        turn
      )
    );

  const summary = (turn: string): Effect.Effect<Awaited<ReturnType<typeof db.exec>>> =>
    native(() =>
      db.exec(
        "SELECT compacted_text,compacted_through FROM hosted_agent_sessions WHERE id=(SELECT session_id FROM hosted_turns WHERE id=?)",
        turn
      )
    );

  const seedResults = Effect.fn(function* (id: string, outputs: ReadonlyArray<string>) {
    const entries = outputs.flatMap((output, index) => {
      const identity = (position: number): Pick<CanonicalToolCallEntry, "id" | "turnId"> => ({
        id: TranscriptEntryId.make(`90000000-0000-4000-8000-${String(position).padStart(12, "0")}`),
        turnId: TranscriptTurnId.make(id),
      });

      const call = {
        occurredAt: DateTime.makeUnsafe(now),
        iteration: AgentIteration.make(1),
        toolCallId: ToolCallId.make(`call-${index}`),
        operation: CanonicalOperationId.make("memory.recall"),
      };

      return [
        CanonicalToolCallEntry.make({ ...identity(2 * index), ...call, input: {} }),
        CanonicalToolResultEntry.make({
          ...identity(2 * index + 1),
          ...call,
          outcome: ToolSucceeded.make({ output }),
        }),
      ];
    });

    const encoded = yield* Effect.forEach(entries, (entry) =>
      Schema.encodeEffect(TranscriptEntry.pipe(Schema.toCodecJson, Schema.fromJsonString))(entry)
    );

    yield* Effect.forEach(encoded, (entry) =>
      native(() =>
        db.exec(
          "INSERT INTO hosted_transcript(session_id,turn_id,entry_json) SELECT session_id,id,? FROM hosted_turns WHERE id=?",
          entry,
          id
        )
      )
    );
  });

  const sentResults = Effect.fn(function* () {
    const messages = yield* native(() =>
      provider
        .fetch("https://fixture.invalid/compaction-messages")
        .then((response) => response.json())
        .then(
          Schema.decodeUnknownSync(
            Schema.Array(
              Schema.Struct({ role: Schema.String, content: Schema.NullOr(Schema.String) })
            )
          )
        )
    );

    return messages.flatMap(({ role, content }) =>
      role === "tool" && content !== null
        ? [/succeeded.*left out/u.test(content) ? "left out" : content]
        : []
    );
  });

  return {
    db,
    clock,
    midnight,
    providerCalls,
    owner,
    start,
    run,
    deliver,
    seed,
    seedResults,
    sentResults,
    history,
    summary,
  };
});

const compaction = Effect.gen(function* () {
  const { db, clock, midnight, providerCalls, owner, start, run, deliver, seed, history, summary } =
    yield* compactionJourney();

  const before = midnight - 1000;
  yield* clock(before);
  const first = yield* run(before);
  yield* seed(first);
  const firstPrefix = yield* history(first);
  const firstSummary = yield* summary(first);
  yield* providerCalls("invalid");
  yield* run(before);
  expect(yield* history(first)).toEqual(firstPrefix);
  expect(yield* summary(first)).toEqual(firstSummary);
  expect(yield* providerCalls()).toEqual({ calls: 1 });
  yield* native(() => db.exec("UPDATE hosted_agent_sessions SET active_ms=?", before - 86400000));
  const second = yield* run(before);
  yield* seed(second);
  const secondPrefix = yield* history(second);
  yield* run(before);
  expect(yield* providerCalls()).toEqual({ calls: 2 });
  expect(yield* history(second)).toEqual(secondPrefix);
  yield* providerCalls("held");
  const third = yield* start();
  const alarm = yield* owner("clocked-alarm?now=" + before).pipe(Effect.forkChild);

  expect((yield* providerCalls("await-held")).calls).toBe(3);
  yield* native(() =>
    db.exec(
      "UPDATE hosted_transcript SET entry_json=json_set(entry_json,'$.id','90000000-0000-4000-8000-000000000123') WHERE sequence=(SELECT min(sequence) FROM hosted_transcript WHERE turn_id=?)",
      second
    )
  );
  const changed = yield* history(second);
  yield* providerCalls("release");
  expect((yield* Fiber.join(alarm)).status).toBe(204);
  yield* deliver(third);
  expect(yield* history(second)).toEqual(changed);
  expect(yield* summary(second)).toEqual([
    { compacted_text: "Resumen previo", compacted_through: 0 },
  ]);
  yield* providerCalls("valid");
  yield* run(before);
  expect(yield* providerCalls()).toEqual({ calls: 3 });
  expect(yield* history(second)).toEqual(changed);
  yield* clock(midnight);
  yield* run(midnight);
  expect(yield* providerCalls()).toEqual({ calls: 4 });
  expect(yield* history(second)).toEqual([]);
  expect(yield* history(first)).toEqual(firstPrefix);
  expect(
    yield* native(() =>
      db.exec("SELECT day_ms,used FROM hosted_compaction_budgets ORDER BY day_ms")
    )
  ).toEqual([
    { day_ms: midnight - dayMs, used: 3 },
    { day_ms: midnight, used: 1 },
  ]);
  yield* native(() =>
    db.exec(
      "UPDATE hosted_agent_sessions SET active_ms=CASE WHEN id=(SELECT session_id FROM hosted_turns WHERE id=?) THEN ? ELSE active_ms-86400000 END",
      first,
      midnight
    )
  );
  yield* native(() =>
    db.exec(
      "CREATE TRIGGER hold_prefix BEFORE DELETE ON hosted_transcript WHEN OLD.sequence=(SELECT min(sequence) FROM hosted_transcript) BEGIN SELECT RAISE(IGNORE); END"
    )
  );
  yield* run(midnight);
  expect(yield* providerCalls()).toEqual({ calls: 5 });
  expect(yield* history(first)).toEqual(firstPrefix);
  expect(yield* summary(first)).toEqual(firstSummary);
});

const oversizedTranscript = Effect.gen(function* () {
  const { db, clock, midnight, providerCalls, run, seed, history } = yield* compactionJourney();
  const before = midnight - 1000;
  yield* clock(before);
  yield* providerCalls("valid");
  const oversized = yield* run(before);
  yield* seed(oversized, "店".repeat(4000));
  const retained = yield* history(oversized);
  yield* run(before);
  yield* run(before);
  yield* run(before);
  expect(yield* providerCalls()).toEqual({ calls: 0 });
  expect(yield* history(oversized)).toEqual(retained);

  yield* native(() => db.exec("UPDATE hosted_agent_sessions SET active_ms=?", before - dayMs));
  const later = yield* run(before);
  yield* seed(later);
  yield* run(before);
  expect(yield* providerCalls()).toEqual({ calls: 1 });
  expect(yield* history(later)).toEqual([]);
});

const fittingPrefix = Effect.gen(function* () {
  const { db, clock, midnight, providerCalls, run, seed, history, summary } =
    yield* compactionJourney();

  const before = midnight - 1000;
  yield* clock(before);
  yield* providerCalls("valid");
  const oldest = yield* run(before);
  const middle = yield* run(before);
  const newest = yield* run(before);
  yield* native(() => db.exec("DELETE FROM hosted_transcript"));

  yield* Effect.forEach([oldest, middle, newest], (turn) => seed(turn, "店".repeat(4000), 34));
  const retained = yield* history(newest);
  yield* run(before);
  expect(yield* providerCalls()).toEqual({ calls: 1 });
  expect(yield* history(oldest)).toEqual([]);
  expect(yield* history(middle)).toEqual([]);
  expect(yield* history(newest)).toEqual(retained);
  expect(yield* summary(newest)).toMatchObject([
    { compacted_through: Number(retained[0]?.["sequence"]) - 1 },
  ]);

  yield* run(before);
  expect(yield* providerCalls()).toEqual({ calls: 2 });
  expect(yield* history(newest)).toEqual([]);
});

const oversizedTurn = Effect.gen(function* () {
  const { db, clock, midnight, providerCalls, run, seedResults, sentResults, history } =
    yield* compactionJourney();

  const before = midnight - 1000;
  yield* clock(before);
  yield* providerCalls("valid");
  const oversized = yield* run(before);
  const later = yield* run(before);
  yield* native(() => db.exec("DELETE FROM hosted_transcript"));

  const outputs = [100, 100, 400, 100, 100, 450, 100, 100].map((kilobytes, index) =>
    String(index).repeat(kilobytes * 1000)
  );

  yield* seedResults(oversized, outputs);
  yield* seedResults(later, ["9".repeat(950_000)]);
  const retained = yield* history(later);
  yield* run(before);
  expect(yield* providerCalls()).toEqual({ calls: 1 });
  expect(yield* sentResults()).toEqual(
    outputs.map((output, index) => ([2, 5].includes(index) ? "left out" : JSON.stringify(output)))
  );
  expect(yield* history(oversized)).toEqual([]);
  expect(yield* history(later)).toEqual(retained);

  yield* run(before);
  expect(yield* providerCalls()).toEqual({ calls: 2 });
  expect(yield* sentResults()).toEqual(["left out"]);
  expect(yield* history(later)).toEqual([]);
});

const pagedQuestions = Effect.gen(function* () {
  const { db, post, provider, user, start, proposal, now } = yield* journey();

  const compactions = (mode?: string): Effect.Effect<unknown> =>
    native(() =>
      provider
        .fetch(
          "https://fixture.invalid/compaction",
          mode === undefined ? {} : { method: "POST", body: mode }
        )
        .then((response) => response.json())
    );

  const ask = Effect.fn(function* (pages: number) {
    yield* native(() => db.refillRequestBurst(alice.user));
    const page = { name: "transactions__listTransactions", arguments: '{"query":{}}' };
    yield* native(() =>
      provider.fetch("https://fixture.invalid/tools", {
        method: "POST",
        body: JSON.stringify(Array.from({ length: pages }, () => page)),
      })
    );
    const turnId = yield* start();

    const settled = yield* settledRows(
      user,
      "SELECT state FROM hosted_turns WHERE id=? AND state NOT IN ('queued','running')",
      turnId
    );

    return { turnId, settled };
  });

  const answered = Effect.fn(function* () {
    const { turnId, settled } = yield* ask(1);
    expect(settled).toEqual([{ state: "proposed" }]);
    const { receipt } = yield* proposal(turnId);
    expect((yield* post("/delivery", { turnId, receipt })).status).toBe(200);
  });

  yield* native(() =>
    db.exec(
      "UPDATE users SET trial_started_at_ms=created_at_ms,trial_ends_at_ms=created_at_ms+604800000 WHERE id=?",
      alice.user
    )
  );
  yield* native(() =>
    db.exec(
      "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<34) INSERT INTO transactions(id,user_id,amount,currency,direction,counterparty,category_id,notes,occurred_at_ms,created_at_ms) SELECT printf('30000000-0000-4000-8000-%012d',i),?,'42000','COP','outflow',?,?,?,?-i,? FROM n",
      alice.user,
      "店".repeat(120),
      category,
      "餐".repeat(500),
      now,
      now
    )
  );
  yield* native(() => provider.fetch("https://fixture.invalid/release"));

  yield* answered();
  yield* answered();
  expect(yield* compactions()).toEqual({ calls: 0 });
  yield* answered();
  expect(yield* compactions("invalid")).toEqual({ calls: 1 });

  expect((yield* ask(10)).settled).toEqual([{ state: "failed" }]);
  yield* answered();
});

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  test.effect(
    "answers consecutive questions that each read a Transaction page and the question after one that outgrew the model",
    () => pagedQuestions
  );
  test.effect(
    "preserves the exact Transcript and prior summary for invalid and stale Compaction and renews three shared Session attempts at UTC midnight",
    () => compaction
  );
  test.effect(
    "compacts a later Session on a day when an earlier Transcript was too large to send three times",
    () => oversizedTranscript
  );
  test.effect(
    "compacts the most complete Turns that fit when the whole Transcript is too large to send",
    () => fittingPrefix
  );
  test.effect(
    "compacts a Turn that is too large to send without its largest results, then the Turns after it",
    () => oversizedTurn
  );
});
