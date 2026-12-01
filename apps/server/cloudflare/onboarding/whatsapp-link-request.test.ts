import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Clock, Effect, Schema } from "effect";
import { expect } from "vitest";
import { type InboundContent, inboundWith } from "../signed-whatsapp.test-fixture";
import { native, nativeHostedPlatform } from "../user-store.test-fixture";

const secret = "callback-fixture-secret";

const caller = "CO.TrialEnding";

const dayMs = 86_400_000;

const linkRequest = "vincula tu cuenta de Google o Microsoft";

const Recorded = Schema.Array(Schema.Struct({ id: Schema.String }));

const Answers = Schema.Array(Schema.Struct({ answer: Schema.String }));

const text = (body: string): InboundContent => ({ type: "text", text: { body } });

const acepto: InboundContent = {
  type: "interactive",
  interactive: {
    type: "button_reply",
    button_reply: { id: "fidy-consent-accept", title: "Acepto" },
  },
};

const answerAfterSignup = Effect.fn(function* (trialDaysElapsed: number) {
  const runtime = yield* (yield* nativeHostedPlatform)();

  const provider = (yield* native(() =>
    runtime.getDurableObjectNamespace("CONTROL", "hosted-provider")
  )).getByName("provider");

  const directory = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "Directory", { name: "directory-v1" })
  );

  const send = Effect.fn(function* (
    content: InboundContent,
    options: Partial<Omit<Parameters<typeof inboundWith>[1], "content" | "caller">> = {}
  ) {
    const response = yield* inboundWith(runtime, { caller, secret, ...options, content });
    yield* native(() => response.arrayBuffer());

    return response.status;
  });

  expect(yield* send(text("Hola"))).toBe(200);
  const now = yield* Clock.currentTimeMillis;

  const [invitation] = yield* Schema.decodeUnknownEffect(Recorded)(
    yield* native(() =>
      provider.fetch("https://fixture.invalid/kapso").then((reply) => reply.json())
    )
  );

  if (invitation === undefined) return yield* Effect.die("Missing invitation");
  expect(yield* send(acepto, { reply: invitation.id, occurredMs: now + 2000 })).toBe(200);

  const [route] = yield* Schema.decodeUnknownEffect(
    Schema.Array(Schema.Struct({ user_id: Schema.String }))
  )(yield* native(() => directory.exec("SELECT user_id FROM whatsapp_routes")));

  if (route === undefined) return yield* Effect.die("Missing WhatsApp-created User");

  const store = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "UserStore", { name: route.user_id })
  );

  yield* native(() =>
    store.exec(
      "UPDATE users SET trial_started_at_ms=trial_started_at_ms-?,trial_ends_at_ms=trial_ends_at_ms-?",
      trialDaysElapsed * dayMs,
      trialDaysElapsed * dayMs
    )
  );
  yield* native(() => provider.fetch("https://fixture.invalid/release"));
  expect(yield* send(text("¿Qué gasté hoy?"), { occurredMs: now + 3000 })).toBe(202);

  const [answered] = yield* Schema.decodeUnknownEffect(Answers)(
    yield* native(() =>
      expect
        .poll(() => store.exec("SELECT answer FROM hosted_turns WHERE answer IS NOT NULL"), {
          timeout: 10000,
        })
        .toHaveLength(1)
        .then(() => store.exec("SELECT answer FROM hosted_turns WHERE answer IS NOT NULL"))
    )
  );

  if (answered === undefined) return yield* Effect.die("Missing answer");

  return answered.answer;
});

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  test.effect(
    "asks a WhatsApp-only User to link Google or Microsoft in an answer before the TrialPeriod ends",
    () =>
      Effect.gen(function* () {
        const answer = yield* answerAfterSignup(5);
        expect(answer).toContain(linkRequest);
        expect(answer).toContain("https://app.fidyapp.com/login");
      })
  );
  test.effect("keeps answering a WhatsApp-only User early in the TrialPeriod without asking", () =>
    Effect.gen(function* () {
      expect(yield* answerAfterSignup(0)).not.toContain(linkRequest);
    })
  );
});
