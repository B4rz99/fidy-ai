import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Clock, DateTime, Effect, Schema } from "effect";
import { expect } from "vitest";
import { DisclosureSnapshot } from "~/consent/declarations";
import { whatsappSignupDisclosure } from "~/consent/operations";
import { alice, bob, seed } from "~/test-support/financial-user-store.test-fixture";
import { chatWith } from "~/test-support/signed-whatsapp.test-fixture";
import { native, nativeHostedPlatform } from "~/test-support/user-store.test-fixture";
import { journey } from "./turn-journey.test-fixture";

const safeReply = "No pude completar tu solicitud en este momento. Inténtalo más tarde.";

const providerFailure = Effect.fn(function* (mode: string, rounds: number, answer: string) {
  const { db, provider, now } = yield* journey();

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
  yield* native(() =>
    expect.poll(facts, { timeout: 10000 }).toEqual([{ answer, calls: 1, deliveries: 1 }])
  );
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

const whatsappTurn = Effect.fn(function* (text: string, tools: ReadonlyArray<Tool>) {
  const runtime = yield* (yield* nativeHostedPlatform)();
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

  yield* native(() =>
    provider.fetch("https://fixture.invalid/tools", {
      method: "POST",
      body: JSON.stringify(
        tools.map((tool) => ({ name: tool.name, arguments: JSON.stringify(tool.arguments) }))
      ),
    })
  );
  yield* native(() => provider.fetch("https://fixture.invalid/release"));
  expect(
    (yield* chatWith(runtime, {
      text,
      caller,
      secret: "callback-fixture-secret",
      occurredMs: now,
    })).status
  ).toBe(202);

  return { owner, provider };
});

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  test.effect(
    "offers the Forwarding address operations on WhatsApp and discloses the address it reads",
    () =>
      Effect.gen(function* () {
        const { owner, provider } = yield* whatsappTurn(
          "¿Cuál es mi correo para reenviar gastos?",
          [{ name: "ingestion__getEmailForwarding", arguments: {} }]
        );

        const settled = (): Promise<ReadonlyArray<unknown>> =>
          owner.local.exec(
            "SELECT state,instr(answer,'Te envié tu dirección de reenvío en un mensaje aparte')>0 AS promised,instr(answer,'@fidymail.com')>0 AS disclosed,(SELECT count(*) FROM hosted_tool_calls) AS calls,(SELECT count(*) FROM whatsapp_deliveries WHERE operation_id=t.id) AS deliveries FROM hosted_turns t"
          );

        yield* native(() =>
          expect
            .poll(settled, { timeout: 10000 })
            .toEqual([{ state: "proposed", promised: 0, disclosed: 1, calls: 1, deliveries: 1 }])
        );

        const tools = (): Promise<ReadonlyArray<string>> =>
          provider
            .fetch("https://fixture.invalid/tools")
            .then((reply) => reply.json())
            .then(Schema.decodeUnknownSync(Schema.Array(Schema.String)));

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

  test.effect("reads the onboarding step through the same canonical query", () =>
    Effect.gen(function* () {
      const { owner, provider } = yield* whatsappTurn("¿qué sigue?", [
        { name: "onboarding__getOnboarding", arguments: { query: {} } },
      ]);

      const turnRows = (): Promise<ReadonlyArray<unknown>> =>
        owner.local.exec(
          "SELECT state,(SELECT count(*) FROM hosted_tool_calls WHERE turn_id=t.id) AS calls FROM hosted_turns t"
        );

      yield* native(() =>
        expect.poll(turnRows, { timeout: 10000 }).toEqual([{ state: "proposed", calls: 1 }])
      );

      const toolNames = (): Promise<ReadonlyArray<string>> =>
        provider
          .fetch("https://fixture.invalid/tools")
          .then((reply) => reply.json())
          .then(Schema.decodeUnknownSync(Schema.Array(Schema.String)));

      const offered = yield* native(toolNames);

      expect(offered).toContain("onboarding__getOnboarding");
      expect(
        yield* owner.exec(
          "SELECT count(*) AS steps FROM hosted_transcript WHERE entry_json LIKE '%first-expense%'"
        )
      ).toEqual([{ steps: 1 }]);
    })
  );

  test.effect("names the Counterparty in the WhatsApp expense confirmation", () =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;

      const { owner } = yield* whatsappTurn("Pagué 42 mil en Crepes & Waffles", [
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

      const answers = (): Promise<ReadonlyArray<unknown>> =>
        owner.local.exec("SELECT answer FROM hosted_turns WHERE answer IS NOT NULL");

      yield* native(() => expect.poll(answers, { timeout: 10000 }).toHaveLength(1));

      const [turn] = yield* Schema.decodeUnknownEffect(
        Schema.Array(Schema.Struct({ answer: Schema.String }))
      )(yield* native(answers));

      expect(turn?.answer).toContain("Registré un gasto de 42.000 pesos en Crepes & Waffles (");
    })
  );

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
