import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Clock, Effect, Schema } from "effect";
import { expect } from "vitest";
import { DisclosureSnapshot } from "../../src/shell/consent/contract";
import { whatsappSignupDisclosure } from "../../src/shell/consent/operations";
import { alice, bob, seed } from "../financial-user-store.test-fixture";
import { chatWith } from "../signed-whatsapp.test-fixture";
import { native, nativeHostedPlatform } from "../user-store.test-fixture";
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

const forwardingTurn = Effect.fn(function* () {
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
      body: JSON.stringify([{ name: "ingestion__getEmailForwarding", arguments: "{}" }]),
    })
  );
  yield* native(() => provider.fetch("https://fixture.invalid/release"));
  expect(
    (yield* chatWith(runtime, {
      text: "¿Cuál es mi correo para reenviar gastos?",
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
        const { owner, provider } = yield* forwardingTurn();

        const settled = (): Promise<ReadonlyArray<unknown>> =>
          owner.local.exec(
            "SELECT state,answer,(SELECT count(*) FROM hosted_tool_calls) AS calls,(SELECT count(*) FROM whatsapp_deliveries WHERE operation_id=t.id) AS deliveries FROM hosted_turns t"
          );

        yield* native(() =>
          expect
            .poll(settled, { timeout: 10000 })
            .toEqual([{ state: "proposed", answer: "Listo.", calls: 1, deliveries: 1 }])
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
