import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Clock, DateTime, Effect, Schema } from "effect";
import { expect } from "vitest";
import { DisclosureSnapshot } from "~/consent/declarations";
import { whatsappSignupDisclosure } from "~/consent/operations";
import { ownerCheckUrl } from "~/maintenance/maintenance-contract";
import { alice, bob, seed } from "~/test-support/financial-user-store.test-fixture";
import { chatWith } from "~/test-support/signed-whatsapp.test-fixture";
import {
  advanceTimers,
  native,
  nativeHostedPlatform,
  scheduledTimers,
  settledCount,
  settledRows,
  userStoreOf,
  virtualTimersDeployment,
} from "~/test-support/user-store.test-fixture";
import { journey } from "./turn-journey.test-fixture";

const safeReply = "No pude completar tu solicitud en este momento. Inténtalo más tarde.";

const providerFailure = Effect.fn(function* (mode: string, rounds: number, answer: string) {
  const { db, provider, user, now } = yield* journey();

  const caller = "CO.13491208655302741918",
    portfolio = "123456789012345",
    message = "wamid." + mode;

  yield* native(() =>
    db.exec(
      "UPDATE users SET whatsapp_portfolio_id=?,whatsapp_bsuid=?,whatsapp_verified_at_ms=? WHERE id=?",
      portfolio,
      caller,
      now,
      alice.user
    )
  );

  const directory = yield* native(() =>
    db.runtime.unsafeGetDurableObjectStorage("core", "Directory", { name: "directory-v1" })
  );

  yield* native(() =>
    directory.exec(
      "INSERT INTO whatsapp_routes(portfolio,bsuid,user_id,attempt_id,established) VALUES(?,?,?,?,1)",
      portfolio,
      caller,
      alice.user,
      "hosted-proof"
    )
  );

  const facts = (): ReturnType<typeof db.exec> =>
    db.exec(
      "SELECT answer,(SELECT count(*) FROM hosted_tool_calls WHERE turn_id=t.id) AS calls,(SELECT count(*) FROM whatsapp_deliveries WHERE operation_id=t.id) AS deliveries FROM hosted_turns t"
    );

  const send = (): ReturnType<typeof chatWith> =>
    chatWith(db.runtime, {
      text: "¿Qué recuerdas?",
      caller,
      secret: "callback-fixture-secret",
      occurredMs: now,
      message,
    });

  yield* native(() => provider.fetch("https://fixture.invalid/" + mode));
  yield* native(() => provider.fetch("https://fixture.invalid/release"));
  expect((yield* send()).status).toBe(202);
  yield* settledRows(
    user,
    "SELECT 1 FROM hosted_turns t WHERE answer=? AND (SELECT count(*) FROM whatsapp_deliveries WHERE operation_id=t.id)=1",
    answer
  );
  expect(yield* native(facts)).toEqual([{ answer, calls: 1, deliveries: 1 }]);
  expect((yield* send()).status).toBe(202);
  expect(
    yield* native(() =>
      provider.fetch("https://fixture.invalid/waiting").then((reply) => reply.json())
    )
  ).toMatchObject({ rounds });
  expect(
    yield* native(() =>
      provider.fetch("https://fixture.invalid/sends").then((reply) => reply.json())
    )
  ).toMatchObject({ sends: 1 });
  expect(yield* native(facts)).toEqual([{ answer, calls: 1, deliveries: 1 }]);
});

type Tool = Readonly<{ name: string; arguments: unknown }>;

type Provider = Effect.Success<ReturnType<typeof journey>>["provider"];

const whatsappChannel = Effect.fn(function* (deployment: Readonly<Record<string, string>> = {}) {
  const runtime = yield* (yield* nativeHostedPlatform)(undefined, [], deployment);
  const owner = yield* seed(runtime, alice);
  const now = yield* Clock.currentTimeMillis;

  const caller = "CO.13491208655302741918",
    portfolio = "123456789012345";

  yield* owner.exec(
    "INSERT INTO consent_history(id,user_id,record_type,occurred_at_ms,disclosure_json) VALUES(?,?,'processing_grant',?,?)",
    bob.user,
    alice.user,
    now,
    yield* Schema.encodeEffect(Schema.fromJsonString(DisclosureSnapshot))(
      whatsappSignupDisclosure()
    )
  );
  yield* owner.exec(
    "UPDATE users SET whatsapp_portfolio_id=?,whatsapp_bsuid=?,whatsapp_verified_at_ms=? WHERE id=?",
    portfolio,
    caller,
    now,
    alice.user
  );
  yield* native(() =>
    owner.directory.exec(
      "INSERT INTO whatsapp_routes(portfolio,bsuid,user_id,attempt_id,established) VALUES(?,?,?,?,1)",
      portfolio,
      caller,
      alice.user,
      "hosted-proof"
    )
  );

  const provider = (yield* native(() =>
    runtime.getDurableObjectNamespace("CONTROL", "hosted-provider")
  )).getByName("provider");

  const user = yield* userStoreOf(runtime)(alice.user);

  const say = Effect.fn(function* (text: string) {
    const reply = yield* chatWith(runtime, {
      text,
      caller,
      secret: "callback-fixture-secret",
      occurredMs: now,
    });

    expect(reply.status).toBe(202);
  });

  return { owner, provider, user, say, now };
});

const signaled = Effect.fn(function* (object: Provider, signal: string) {
  const reply = yield* native(() => object.fetch("https://fixture.invalid/" + signal));
  yield* native(() => reply.arrayBuffer());
  expect(reply.status, signal).toBe(204);
});

const answered = Effect.fn(function* (
  { owner, provider, user }: Effect.Success<ReturnType<typeof whatsappChannel>>,
  answer: string
) {
  yield* settledRows(
    user,
    "SELECT 1 FROM hosted_turns t WHERE state='proposed' AND (SELECT count(*) FROM whatsapp_deliveries WHERE operation_id=t.id)=1"
  );
  expect(yield* owner.exec("SELECT answer FROM hosted_turns")).toEqual([{ answer }]);
  expect(
    yield* native(() =>
      provider.fetch("https://fixture.invalid/kapso?atLeast=1").then((reply) => reply.json())
    )
  ).toMatchObject([{ body: { text: { body: answer } } }]);
});

const abandonedTurn = Effect.fn(function* (operation: string, answer: string) {
  const channel = yield* whatsappChannel();
  const { owner, say, user, now } = channel;
  yield* signaled(user, "hold-alarm");
  yield* say("Registra 42 mil en Mercado");
  yield* signaled(user, "missed-alarm");
  yield* owner.exec("UPDATE hosted_turns SET state='running',deadline_ms=?", now - 1);
  yield* owner.exec(
    "INSERT INTO hosted_tool_calls SELECT id,'first-call',?,'Succeeded',? FROM hosted_turns",
    operation,
    now
  );
  yield* signaled(user, "resume-alarm");
  expect((yield* native(() => user.fetch(ownerCheckUrl, { method: "POST" }))).status).toBe(204);
  yield* answered(channel, answer);
});

const whatsappTurn = Effect.fn(function* (text: string, tools: ReadonlyArray<Tool>) {
  const { owner, provider, user, say } = yield* whatsappChannel();

  yield* native(() =>
    provider.fetch("https://fixture.invalid/tools", {
      method: "POST",
      body: JSON.stringify(
        tools.map((tool) => ({ name: tool.name, arguments: JSON.stringify(tool.arguments) }))
      ),
    })
  );
  yield* native(() => provider.fetch("https://fixture.invalid/release"));
  yield* say(text);

  return { owner, provider, user };
});

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  test.effect(
    "offers the Forwarding address operations on WhatsApp and discloses the address it reads",
    () =>
      Effect.gen(function* () {
        const { owner, provider, user } = yield* whatsappTurn(
          "¿Cuál es mi correo para reenviar gastos?",
          [{ name: "ingestion__getEmailForwarding", arguments: {} }]
        );

        const settled = (): Promise<ReadonlyArray<unknown>> =>
          owner.local.exec(
            "SELECT state,instr(answer,'Te envié tu dirección de reenvío en un mensaje aparte')>0 AS promised,instr(answer,'@fidymail.com')>0 AS disclosed,(SELECT count(*) FROM hosted_tool_calls) AS calls,(SELECT count(*) FROM whatsapp_deliveries WHERE operation_id=t.id) AS deliveries FROM hosted_turns t"
          );

        yield* settledRows(
          user,
          "SELECT 1 FROM hosted_turns t WHERE state='proposed' AND (SELECT count(*) FROM whatsapp_deliveries WHERE operation_id=t.id)=1"
        );
        expect(yield* native(settled)).toEqual([
          { state: "proposed", promised: 0, disclosed: 1, calls: 1, deliveries: 1 },
        ]);

        const tools = (): Promise<ReadonlyArray<string>> =>
          provider
            .fetch("https://fixture.invalid/tools")
            .then((reply) => reply.json())
            .then(Schema.String.pipe(Schema.Array, Schema.decodeUnknownSync));

        const offered = yield* native(tools);

        expect(offered).toContain("transactions__createTransaction");
        expect(offered).toContain("ingestion__getEmailForwarding");
        expect(offered).toContain("ingestion__enableEmailForwarding");
        expect(
          yield* owner.exec(
            "SELECT count(*) AS disclosed FROM hosted_transcript WHERE entry_json LIKE '%@fidymail.com%'"
          )
        ).toEqual([{ disclosed: 1 }]);
      })
  );

  test.effect("names the Counterparty in the WhatsApp expense confirmation", () =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;

      const { owner, user } = yield* whatsappTurn("Pagué 42 mil en Crepes & Waffles", [
        {
          name: "transactions__createTransaction",
          arguments: {
            payload: {
              direction: "outflow",
              money: { amount: "42000", currency: "COP" },
              occurredAt: DateTime.formatIso(DateTime.makeUnsafe(now - 60_000)),
              counterparty: "Crepes & Waffles",
            },
          },
        },
      ]);

      const answers = yield* settledCount(1)(
        user,
        "SELECT answer FROM hosted_turns WHERE answer IS NOT NULL"
      );

      const [turn] = yield* Schema.decodeUnknownEffect(
        Schema.Array(Schema.Struct({ answer: Schema.String }))
      )(answers);

      expect(turn?.answer).toContain("Registré un gasto de 42.000 pesos en Crepes & Waffles (");
    })
  );

  test.effect("answers on WhatsApp when a later provider round never returns", () =>
    Effect.gen(function* () {
      const channel = yield* whatsappChannel(virtualTimersDeployment);
      const { provider, say, user } = channel;
      yield* signaled(provider, "hang-after-query");
      yield* say("¿Qué recuerdas?");
      yield* signaled(provider, "inference-held");
      yield* scheduledTimers(user)({ count: 1, minDelay: 120_000, maxDelay: 120_000 });
      yield* advanceTimers(user)(30_000);
      yield* signaled(provider, "release");
      yield* signaled(provider, "later-round-held");
      yield* scheduledTimers(user)({ count: 1, minDelay: 120_000, maxDelay: 120_000 });

      yield* advanceTimers(user)(95_000);

      yield* answered(channel, safeReply);
    })
  );

  for (const [evidence, operation, answer] of [
    ["no committed operation", "memory.recall", safeReply],
    [
      "a committed operation",
      "transactions.createTransaction",
      "Una operación se completó; el estado de las demás no está confirmado.",
    ],
  ] as const) {
    test.effect("answers a WhatsApp turn abandoned by its runtime with " + evidence, () =>
      abandonedTurn(operation, answer)
    );
  }

  for (const [mode, rounds, answer] of [
    ["unavailable-after-query", 2, safeReply],
    ["invalid-after-query", 3, safeReply],
    ["repair-after-query", 3, "Listo."],
  ] as const) {
    test.effect("preserves one committed query and one WhatsApp reply for provider " + mode, () =>
      providerFailure(mode, rounds, answer)
    );
  }
});
