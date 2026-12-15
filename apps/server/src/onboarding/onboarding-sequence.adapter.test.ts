import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Clock, DateTime, Effect, Schedule, Schema } from "effect";
import type { DurableObjectStorageHandle } from "miniflare";
import { expect } from "vitest";
import { pendingExecutionRecoveryMs } from "~/agent/agent-contract";
import {
  type InboundContent,
  inboundWith,
  signedWebhook,
} from "~/test-support/signed-whatsapp.test-fixture";
import { native, nativeHostedPlatform } from "~/test-support/user-store.test-fixture";

const secret = "callback-fixture-secret";

const caller = "CO.Activated";

const dayMs = 86_400_000;

const emailOffer = "¿Quieres que se registren automáticamente los gastos que llegan a tu correo?";

const text = (body: string): InboundContent => ({ type: "text", text: { body } });

const acepto: InboundContent = {
  type: "interactive",
  interactive: {
    type: "button_reply",
    button_reply: { id: "fidy-consent-accept", title: "Acepto" },
  },
};

const Recorded = Schema.Array(Schema.Struct({ id: Schema.String }));

const Answers = Schema.Array(Schema.Struct({ answer: Schema.String }));

const Routes = Schema.Array(Schema.Struct({ user_id: Schema.String }));

const Correlations = Schema.Array(Schema.Struct({ correlation: Schema.String }));

const Alarm = Schema.Struct({ alarm: Schema.NullOr(Schema.Int) });

const DirectSend = Schema.Struct({
  body: Schema.Struct({
    recipient: Schema.String,
    text: Schema.optionalKey(Schema.Struct({ body: Schema.String })),
  }),
});

const enableForwarding: Tool = { name: "ingestion__enableEmailForwarding", arguments: {} };

const readForwarding: Tool = { name: "ingestion__getEmailForwarding", arguments: {} };

const forwardingAddress = /^[0-9a-f]{48}@fidymail\.com$/u;

type Tool = Readonly<{ name: string; arguments: unknown }>;

const expense = (notes: string, amount: string, occurredMs: number): Tool => ({
  name: "transactions__createTransaction",
  arguments: {
    payload: {
      direction: "outflow",
      money: { amount, currency: "COP" },
      occurredAt: DateTime.formatIso(DateTime.makeUnsafe(occurredMs)),
      notes,
    },
  },
});

const activatedUser = Effect.fn(function* (deployment: Readonly<Record<string, string>> = {}) {
  const runtime = yield* (yield* nativeHostedPlatform)(undefined, [], deployment);

  const provider = (yield* native(() =>
    runtime.getDurableObjectNamespace("CONTROL", "hosted-provider")
  )).getByName("provider");

  const directory = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "Directory", { name: "directory-v1" })
  );

  const start = yield* Clock.currentTimeMillis;
  let sent = 0;

  const send = Effect.fn(function* (
    content: InboundContent,
    options: Partial<Readonly<{ reply: string }>> = {}
  ) {
    sent += 1;

    const response = yield* inboundWith(runtime, {
      ...options,
      caller,
      secret,
      content,
      occurredMs: start + sent * 1000,
    });

    yield* native(() => response.arrayBuffer());

    return response.status;
  });

  expect(yield* send(text("Hola"))).toBe(200);

  const [invitation] = yield* Schema.decodeUnknownEffect(Recorded)(
    yield* native(() =>
      provider.fetch("https://fixture.invalid/kapso").then((reply) => reply.json())
    )
  );

  if (invitation === undefined) return yield* Effect.die("Missing invitation");
  expect(yield* send(acepto, { reply: invitation.id })).toBe(200);

  const [route] = yield* Schema.decodeUnknownEffect(Routes)(
    yield* native(() => directory.exec("SELECT user_id FROM whatsapp_routes"))
  );

  if (route === undefined) return yield* Effect.die("Missing WhatsApp-created User");

  const store = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "UserStore", { name: route.user_id })
  );

  yield* native(() => provider.fetch("https://fixture.invalid/release"));

  const query = (): ReturnType<typeof store.exec> =>
    store.exec("SELECT answer FROM hosted_turns WHERE answer IS NOT NULL ORDER BY start_ms");

  const answers = Effect.fn(function* (count: number) {
    yield* native(() => expect.poll(query, { timeout: 10000 }).toHaveLength(count));

    const rows = yield* native(() => Promise.resolve().then(query));

    return (yield* Schema.decodeUnknownEffect(Answers)(rows)).map(({ answer }) => answer);
  });

  const pending = (): ReturnType<typeof store.exec> =>
    store.exec(
      "SELECT correlation FROM whatsapp_deliveries WHERE family='hosted' AND state='ambiguous' AND provider_message_id IS NULL"
    );

  const delivered = Effect.fn(function* (message: string) {
    yield* native(() => expect.poll(pending, { timeout: 10000 }).toHaveLength(1));

    const [held] = yield* Schema.decodeUnknownEffect(Correlations)(
      yield* native(() => Promise.resolve().then(pending))
    );

    if (held === undefined) return yield* Effect.die("Missing hosted delivery");
    const now = yield* Clock.currentTimeMillis;

    const status = yield* signedWebhook(
      runtime,
      new TextEncoder().encode(
        yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
          phone_number_id: "123456789012345",
          conversation: { business_scoped_user_id: caller },
          message: {
            id: message,
            kapso: {
              direction: "outbound",
              status: "delivered",
              statuses: [
                {
                  id: message,
                  status: "delivered",
                  timestamp: String(Math.floor(now / 1000)),
                  recipient_user_id: caller,
                  biz_opaque_callback_data: held.correlation,
                },
              ],
            },
          },
        })
      ),
      { secret, event: "whatsapp.message.delivered" }
    );

    expect(status.status).toBe(200);
    yield* native(() =>
      expect
        .poll(() => store.exec("SELECT id FROM hosted_turns WHERE state='proposed'"), {
          timeout: 10000,
        })
        .toHaveLength(0)
    );
  });

  let answered = 0;

  const turn = Effect.fn(function* (request: string, tools: ReadonlyArray<Tool>) {
    yield* native(() =>
      provider.fetch("https://fixture.invalid/tools", {
        method: "POST",
        body: JSON.stringify(
          tools.map((tool) => ({ name: tool.name, arguments: JSON.stringify(tool.arguments) }))
        ),
      })
    );
    expect(yield* send(text(request))).toBe(202);
    answered += 1;
    yield* delivered("wamid.answer-" + answered);
    const all = yield* answers(answered);

    const latest = all[answered - 1];

    if (latest === undefined) return yield* Effect.die("Missing hosted answer");

    return latest;
  });

  const systemPrompt = Effect.fn(function* () {
    const prompts = yield* Schema.decodeUnknownEffect(Schema.Array(Schema.String))(
      yield* native(() =>
        provider.fetch("https://fixture.invalid/system-prompt").then((reply) => reply.json())
      )
    );

    return prompts.join("\n");
  });

  const texts = Effect.fn(function* () {
    const sent = yield* Schema.decodeUnknownEffect(Schema.Array(DirectSend))(
      yield* native(() =>
        provider.fetch("https://fixture.invalid/kapso").then((reply) => reply.json())
      )
    );

    return sent.flatMap(({ body }) =>
      body.recipient === caller && body.text !== undefined ? [body.text.body] : []
    );
  });

  const user = (yield* native(() =>
    runtime.getDurableObjectNamespace("USER_STORE", "core")
  )).getByName(route.user_id);

  const alarmAt = Effect.fn(function* (instant: number) {
    const response = yield* native(() =>
      user.fetch("https://fixture.invalid/clocked-alarm?now=" + instant)
    );

    expect(response.status).toBe(204);
  });

  const scheduledAlarm = Effect.fn(function* () {
    const reply = yield* native(() => user.fetch("https://fixture.invalid/alarm"));
    const { alarm } = yield* Schema.decodeUnknownEffect(Alarm)(yield* native(() => reply.json()));

    return alarm;
  });

  const templates = Effect.fn(function* () {
    return yield* Schema.decodeUnknownEffect(Schema.Array(Schema.String))(
      yield* native(() =>
        provider.fetch("https://fixture.invalid/templates").then((reply) => reply.json())
      )
    );
  });

  return {
    runtime,
    provider,
    store,
    user,
    start,
    turn,
    send,
    systemPrompt,
    texts,
    alarmAt,
    scheduledAlarm,
    templates,
  };
});

const confirmGmailForwarding = (
  store: DurableObjectStorageHandle,
  at: number
): Effect.Effect<unknown> =>
  native(() =>
    store.exec(
      "INSERT INTO notices(id,user_id,kind,natural_key,correlation,staged_ms,not_before_ms,expires_ms,retain_until_ms,outcome) SELECT 'verification',id,'GmailForwardingVerified','verification','76f1b0c4-1f5a-4c1d-9d8e-2a3b4c5d6e7f',?,?,?,?,'accepted' FROM users",
      at,
      at,
      at + 7 * dayMs,
      at + 7 * dayMs
    )
  );

const activateOutsideWhatsApp = (
  store: DurableObjectStorageHandle,
  at: number
): Effect.Effect<unknown> =>
  native(() =>
    store.exec(
      "INSERT INTO onboarding_progress(user_id,activated_ms,next_offer_ms) SELECT id,?,? FROM users",
      at,
      at + dayMs
    )
  );

const receiveAutomaticForward = (
  store: DurableObjectStorageHandle,
  at: number
): Effect.Effect<unknown> =>
  native(() =>
    store.exec(
      "INSERT INTO forwarded_email_receipts(id,user_id,received_at_ms,expires_at_ms,admission) SELECT 'automatic-forward',id,?,?,'automatic' FROM users",
      at,
      at + 90 * dayMs
    )
  );

const proposedAnswers = (store: DurableObjectStorageHandle): ReturnType<typeof expect.poll> =>
  expect.poll(
    () => store.exec("SELECT answer FROM hosted_turns WHERE state='proposed' ORDER BY start_ms"),
    { timeout: 10000 }
  );

const emailOfferFound = (store: DurableObjectStorageHandle): ReturnType<typeof expect.poll> =>
  expect.poll(
    () =>
      store.exec(
        "SELECT instr(answer,?) > 0 AS found FROM hosted_turns WHERE state='proposed' ORDER BY start_ms DESC LIMIT 1",
        emailOffer
      ),
    { timeout: 10000 }
  );

const latestDelivery = (store: DurableObjectStorageHandle): ReturnType<typeof expect.poll> =>
  expect.poll(
    () =>
      store.exec(
        "SELECT state,(SELECT email_offer_turn IS NULL FROM onboarding_progress) AS pending FROM whatsapp_deliveries WHERE family='hosted' ORDER BY rowid DESC LIMIT 1"
      ),
    { timeout: 10000 }
  );

const fillNoticeSpend = (store: DurableObjectStorageHandle, at: number): Effect.Effect<unknown> =>
  native(() =>
    store.exec(
      "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<64) INSERT INTO provider_spend_attempts(phase,at_ms,units) SELECT 'noticeSend',?,1 FROM n",
      at
    )
  );

const fillDisclosureAllowance = (
  store: DurableObjectStorageHandle,
  at: number
): Effect.Effect<unknown> =>
  native(() =>
    store.exec(
      "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<8) INSERT INTO reminder_disclosures(id,user_id,portfolio,bsuid,endpoint,request_message,created_ms,expires_ms,attempt_ms,correlation,disclosure,body,digest,state,kind) SELECT 'capped-'||i,u.id,'portfolio','bsuid','endpoint','capped-'||i,?,?,?,'capped-correlation-'||i,'{}','{}','digest','expired','budget-threshold' FROM n,users u",
      at,
      at,
      at
    )
  ).pipe(
    Effect.andThen(
      native(() =>
        store.exec(
          "INSERT INTO reminder_choices(user_id,message,offer_id,choice) SELECT user_id,'choice-'||id,id,'declined' FROM reminder_disclosures WHERE id LIKE 'capped-%'"
        )
      )
    )
  );

const nextDaytime = (start: number): number =>
  DateTime.toEpochMillis(
    DateTime.makeUnsafe(
      DateTime.formatIsoDate(DateTime.makeUnsafe(start + 2 * dayMs)) + "T15:00:00Z"
    )
  );

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  test.effect(
    "asks for email capture once, right after the User's first Transaction, and not again after a decline",
    () =>
      Effect.gen(function* () {
        const { turn, start } = yield* activatedUser();

        const first = yield* turn("almuerzo 25 mil", [expense("Almuerzo", "25000", start)]);
        expect(first).toContain("Registré un gasto de");
        expect(first).toContain(emailOffer);
        expect(yield* turn("no, gracias", [])).not.toContain(emailOffer);

        const second = yield* turn("taxi 10 mil", [expense("Taxi", "10000", start)]);
        expect(second).toContain("Registré un gasto de");
        expect(second).not.toContain(emailOffer);
      })
  );
  test.effect(
    "asks for email capture on the next WhatsApp answer when Activation came from outside a WhatsApp answer",
    () =>
      Effect.gen(function* () {
        const { turn, start, store } = yield* activatedUser();
        yield* activateOutsideWhatsApp(store, start);

        expect(yield* turn("hola", [])).toContain(emailOffer);
        expect(yield* turn("¿qué más puedes hacer?", [])).not.toContain(emailOffer);
      })
  );
  test.effect(
    "keeps the email offer pending when its answer is rejected and asks again on the next answer",
    () =>
      Effect.gen(function* () {
        const { provider, store, start, send, alarmAt } = yield* activatedUser();
        yield* activateOutsideWhatsApp(store, start);

        yield* native(() =>
          provider.fetch("https://fixture.invalid/tools", {
            method: "POST",
            body: JSON.stringify([]),
          })
        );
        yield* native(() => provider.fetch("https://fixture.invalid/kapso-reject"));
        yield* native(() => provider.fetch("https://fixture.invalid/kapso-reject"));
        expect(yield* send(text("hola"))).toBe(202);

        yield* native(() => latestDelivery(store).toEqual([{ state: "rejected", pending: 1 }]));

        yield* alarmAt(start + pendingExecutionRecoveryMs + 1_000);
        yield* native(() =>
          provider.fetch("https://fixture.invalid/tools", {
            method: "POST",
            body: JSON.stringify([]),
          })
        );
        expect(yield* send(text("hola otra vez"))).toBe(202);

        yield* native(() => emailOfferFound(store).toEqual([{ found: 1 }]));
      })
  );
  test.effect(
    "does not ask for email capture after the User already read the Forwarding address",
    () =>
      Effect.gen(function* () {
        const { turn, start } = yield* activatedUser();

        const read = yield* turn("¿Cuál es mi dirección de reenvío?", [readForwarding]);
        expect(read).toContain("@fidymail.com");

        const first = yield* turn("almuerzo 25 mil", [expense("Almuerzo", "25000", start)]);
        expect(first).toContain("Registré un gasto de");
        expect(first).not.toContain(emailOffer);
      })
  );
  test.effect("sends the Forwarding address alone in its own message when the User accepts", () =>
    Effect.gen(function* () {
      const { provider, turn, start, texts } = yield* activatedUser();
      yield* turn("almuerzo 25 mil", [expense("Almuerzo", "25000", start)]);
      const before = yield* texts();

      yield* native(() => provider.fetch("https://fixture.invalid/kapso-accept"));
      const accepted = yield* turn("sí", [enableForwarding]);
      expect(accepted).toContain("Te envié tu dirección de reenvío en un mensaje aparte");
      expect(accepted).toContain("compra reciente de tu banco");
      expect(accepted).not.toContain("@fidymail.com");

      const sent = (yield* texts()).slice(before.length);
      const addresses = sent.filter((body) => forwardingAddress.test(body));
      expect(addresses).toHaveLength(1);
    })
  );
  test.effect("includes the Forwarding address inline when its Notice is rejected", () =>
    Effect.gen(function* () {
      const { provider, turn, start, texts, store } = yield* activatedUser();
      yield* turn("almuerzo 25 mil", [expense("Almuerzo", "25000", start)]);
      const before = (yield* texts()).length;

      yield* native(() => provider.fetch("https://fixture.invalid/kapso-reject"));
      const answer = yield* turn("sí", [enableForwarding]);

      expect(answer).toContain("Tu dirección de reenvío es");
      expect(answer).toMatch(/Tu dirección de reenvío es [0-9a-f]{48}@fidymail\.com/);
      expect(answer).not.toContain("en un mensaje aparte");
      expect(
        yield* native(() =>
          store.exec("SELECT outcome FROM notices WHERE kind='ForwardingAddress'")
        )
      ).toEqual([{ outcome: "rejected" }]);

      const sent = (yield* texts()).slice(before);
      expect(sent.filter((body) => body.includes("@fidymail.com"))).toHaveLength(1);
    })
  );
  test.effect("includes the Forwarding address inline when its Notice is ambiguous", () =>
    Effect.gen(function* () {
      const { turn, start, store } = yield* activatedUser();
      yield* turn("almuerzo 25 mil", [expense("Almuerzo", "25000", start)]);

      const answer = yield* turn("sí", [enableForwarding]);

      expect(answer).toContain("Tu dirección de reenvío es");
      expect(answer).toMatch(/Tu dirección de reenvío es [0-9a-f]{48}@fidymail\.com/);
      expect(answer).not.toContain("en un mensaje aparte");
      expect(
        yield* native(() =>
          store.exec("SELECT outcome FROM notices WHERE kind='ForwardingAddress'")
        )
      ).toEqual([{ outcome: "ambiguous" }]);
    })
  );
  test.effect(
    "offers the daily reminder the next day through its own disclosure when no Automatic forwarding is active",
    () =>
      Effect.gen(function* () {
        const { turn, start, alarmAt, templates } = yield* activatedUser();
        yield* turn("almuerzo 25 mil", [expense("Almuerzo", "25000", start)]);

        yield* alarmAt(start + dayMs / 2);
        expect(yield* templates()).toEqual([]);

        yield* alarmAt(nextDaytime(start));
        yield* alarmAt(nextDaytime(start) + 1000);
        expect(yield* templates()).toEqual(["fidy_reminder"]);
      })
  );
  test.effect(
    "offers the daily reminder when Gmail forwarding was confirmed but no Automatic forward has arrived",
    () =>
      Effect.gen(function* () {
        const { turn, start, alarmAt, templates, store } = yield* activatedUser({
          WEEKLY_SUMMARY_ENABLED: "enabled",
        });

        yield* turn("almuerzo 25 mil", [expense("Almuerzo", "25000", start)]);
        yield* confirmGmailForwarding(store, start);
        yield* alarmAt(nextDaytime(start));
        yield* alarmAt(nextDaytime(start) + 1000);

        expect(yield* templates()).toEqual(["fidy_reminder"]);
      })
  );
  test.effect(
    "offers the weekly summary the next day instead when Automatic forwarding is active",
    () =>
      Effect.gen(function* () {
        const { turn, start, alarmAt, templates, store } = yield* activatedUser({
          WEEKLY_SUMMARY_ENABLED: "enabled",
        });

        yield* turn("almuerzo 25 mil", [expense("Almuerzo", "25000", start)]);
        yield* receiveAutomaticForward(store, start);
        yield* alarmAt(nextDaytime(start));
        yield* alarmAt(nextDaytime(start) + 1000);

        const offered = yield* templates().pipe(
          Effect.filterOrFail(
            (names) => names.length > 0,
            () => "pending" as const
          ),
          Effect.retry({ times: 100, schedule: Schedule.spaced("100 millis") })
        );

        expect(offered).toEqual(["fidy_weekly_question"]);
      })
  );
  test.effect(
    "keeps the next-day offer for a later day while the User has no WhatsApp contact to receive it",
    () =>
      Effect.gen(function* () {
        const { turn, start, alarmAt, templates, store } = yield* activatedUser();
        yield* activateOutsideWhatsApp(store, start);

        yield* alarmAt(nextDaytime(start));
        expect(yield* templates()).toEqual([]);

        yield* turn("hola", []);
        yield* alarmAt(nextDaytime(start) + dayMs);
        yield* alarmAt(nextDaytime(start) + dayMs + 1000);
        expect(yield* templates()).toEqual(["fidy_reminder"]);
      })
  );
  test.effect("never offers the next-day message to a User without a WhatsAppIdentity", () =>
    Effect.gen(function* () {
      const { turn, start, alarmAt, templates, store } = yield* activatedUser();
      yield* turn("almuerzo 25 mil", [expense("Almuerzo", "25000", start)]);
      yield* native(() =>
        store.exec(
          "UPDATE users SET whatsapp_portfolio_id=NULL,whatsapp_bsuid=NULL,whatsapp_verified_at_ms=NULL"
        )
      );

      yield* alarmAt(nextDaytime(start));
      yield* alarmAt(nextDaytime(start) + 1000);
      expect(yield* templates()).toEqual([]);
      expect(yield* native(() => store.exec("SELECT next_offer FROM onboarding_progress"))).toEqual(
        [{ next_offer: "none" }]
      );

      yield* alarmAt(nextDaytime(start) + dayMs);
      yield* alarmAt(nextDaytime(start) + dayMs + 1000);
      expect(yield* templates()).toEqual([]);
    })
  );
  test.effect(
    "reschedules the next-day offer instead of dropping it when the User already reached the day's disclosure limit",
    () =>
      Effect.gen(function* () {
        const { turn, start, alarmAt, templates, store } = yield* activatedUser();
        yield* turn("almuerzo 25 mil", [expense("Almuerzo", "25000", start)]);
        yield* fillDisclosureAllowance(store, nextDaytime(start) - 1000);

        yield* alarmAt(nextDaytime(start));
        yield* alarmAt(nextDaytime(start) + 1000);
        expect(yield* templates()).toEqual([]);

        yield* alarmAt(nextDaytime(start) + dayMs);
        yield* alarmAt(nextDaytime(start) + dayMs + 1000);
        expect(yield* templates()).toEqual(["fidy_reminder"]);
      })
  );
  test.effect("reschedules an unexpected next-day offer failure instead of settling it", () =>
    Effect.gen(function* () {
      const { turn, start, alarmAt, scheduledAlarm, templates, store, user } =
        yield* activatedUser();

      yield* activateOutsideWhatsApp(store, start);
      yield* turn("hola", []);

      const [inbound] = yield* native(() =>
        store.exec("SELECT endpoint FROM hosted_whatsapp_inbound ORDER BY occurred_ms DESC LIMIT 1")
      );

      if (inbound === undefined) return yield* Effect.die("Missing inbound message");
      const endpoint = yield* Schema.decodeUnknownEffect(Schema.String)(inbound.endpoint);

      yield* native(() =>
        store.exec(
          "UPDATE hosted_whatsapp_inbound SET endpoint='invalid-endpoint' WHERE endpoint=?",
          endpoint
        )
      );
      yield* native(() => store.exec("DELETE FROM notices"));
      yield* native(() => user.fetch("https://fixture.invalid/clear-alarm"));

      const due = nextDaytime(start);
      yield* alarmAt(due);

      expect(yield* scheduledAlarm()).toBe(due + dayMs);

      yield* native(() =>
        store.exec(
          "UPDATE hosted_whatsapp_inbound SET endpoint=? WHERE endpoint='invalid-endpoint'",
          endpoint
        )
      );
      yield* alarmAt(due + dayMs);
      yield* alarmAt(due + dayMs + 1000);

      expect(yield* templates()).toEqual(["fidy_reminder"]);
    })
  );
  test.effect(
    "postpones the answer that announces the Forwarding address while its Notice is unsettled",
    () =>
      Effect.gen(function* () {
        const { provider, turn, start, store, texts, alarmAt, send } = yield* activatedUser();
        yield* turn("almuerzo 25 mil", [expense("Almuerzo", "25000", start)]);
        const before = (yield* texts()).length;

        yield* fillNoticeSpend(store, start);
        yield* native(() =>
          provider.fetch("https://fixture.invalid/tools", {
            method: "POST",
            body: JSON.stringify([{ name: enableForwarding.name, arguments: JSON.stringify({}) }]),
          })
        );
        expect(yield* send(text("sí"))).toBe(202);
        yield* native(() => proposedAnswers(store).toHaveLength(1));
        yield* alarmAt(start + 60_000);

        expect(
          yield* native(() => store.exec("SELECT answer FROM hosted_turns WHERE state='proposed'"))
        ).toHaveLength(1);
        expect((yield* texts()).length).toBe(before);
        expect(
          yield* native(() =>
            store.exec("SELECT outcome FROM notices WHERE kind='ForwardingAddress'")
          )
        ).toEqual([{ outcome: null }]);
      })
  );
  test.effect("keeps one email offer when the model already asked it", () =>
    Effect.gen(function* () {
      const { provider, turn, start } = yield* activatedUser();

      yield* native(() => provider.fetch("https://fixture.invalid/email-offer"));
      const first = yield* turn("almuerzo 25 mil", [expense("Almuerzo", "25000", start)]);

      expect(first.split(emailOffer)).toHaveLength(2);
    })
  );
  test.effect(
    "delegates the onboarding sequence to its query without asking the email question itself",
    () =>
      Effect.gen(function* () {
        const { turn, start, systemPrompt } = yield* activatedUser();
        yield* turn("almuerzo 25 mil", [expense("Almuerzo", "25000", start)]);

        const prompt = yield* systemPrompt();
        expect(prompt).toContain("Consulta onboarding.getOnboarding");
        expect(prompt).toContain("sigue sus SuggestedOperations");
        expect(prompt).toContain("No escribas esa pregunta");
        expect(prompt).toContain("Nunca escribas ni inventes la dirección de reenvío");
        expect(prompt).not.toContain("Si el Usuario acepta");
        expect(prompt).not.toContain("resumen semanal");
        expect(prompt).not.toContain("recordatorio diario");
        expect(prompt).not.toContain("una sola oferta a la vez");
      })
  );
});
