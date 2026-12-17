import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Clock, DateTime, Effect, Schema } from "effect";
import { afterAll, beforeAll, expect } from "vitest";
import { DisclosureSnapshot } from "~/consent/declarations";
import { whatsappSignupDisclosure } from "~/consent/operations";
import {
  type NativeSubject,
  freshSubject,
  seed,
} from "~/test-support/financial-user-store.test-fixture";
import { newId } from "~/secret-material/secret-material";
import { chatWith } from "~/test-support/signed-whatsapp.test-fixture";
import {
  closeSharedNativeRuntimes,
  evictRunningObject,
  native,
  nativeHostedPlatform,
  settledCount,
  settledRows,
  sharedNativeRuntime,
  warmSharedNativeRuntime,
} from "~/test-support/user-store.test-fixture";
import { hostedProviderControl, journey, sharedHostedJourney } from "./turn-journey.test-fixture";

const bsuidDigits = 20;

const callerOf = (subject: NativeSubject): string =>
  "CO." + subject.user.replaceAll(/\D/gu, "").padEnd(bsuidDigits, "7").slice(0, bsuidDigits);

const safeReply = "No pude completar tu solicitud en este momento. Inténtalo más tarde.";

const providerFailure = Effect.fn(function* (mode: string, rounds: number, answer: string) {
  const { db, provider, user, now, alice } = yield* journey(sharedHostedJourney);

  const caller = callerOf(alice),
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
      provider
        .fetch("https://fixture.invalid/sends?recipient=" + caller)
        .then((reply) => reply.json())
    )
  ).toMatchObject({ sends: 1 });
  expect(yield* native(facts)).toEqual([{ answer, calls: 1, deliveries: 1 }]);
});

type Tool = Readonly<{ name: string; arguments: unknown }>;

const whatsappTurn = Effect.fn(function* (text: string, tools: ReadonlyArray<Tool>) {
  const { runtime } = yield* sharedNativeRuntime(nativeHostedPlatform);
  const alice = freshSubject();
  yield* evictRunningObject(runtime, hostedProviderControl);
  const owner = yield* seed(runtime, alice);
  const now = yield* Clock.currentTimeMillis;

  const caller = callerOf(alice),
    portfolio = "123456789012345";

  yield* owner.exec(
    "INSERT INTO consent_history(id,user_id,record_type,occurred_at_ms,disclosure_json) VALUES(?,?,'processing_grant',?,?)",
    newId(),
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

  const user = (yield* native(() =>
    runtime.getDurableObjectNamespace("USER_STORE", "core")
  )).getByName(alice.user);

  return { owner, provider, user };
});

beforeAll(nativeHostedPlatform.pipe(warmSharedNativeRuntime({})));

afterAll(closeSharedNativeRuntimes);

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

      const { user } = yield* whatsappTurn("Pagué 42 mil en Crepes & Waffles", [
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
