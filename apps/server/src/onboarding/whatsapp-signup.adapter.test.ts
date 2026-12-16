import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Clock, DateTime, Effect, Schedule, Schema } from "effect";
import { expect } from "vitest";
import { whatsappSignupDisclosure } from "~/consent/operations";
import { type InboundContent, inboundWith } from "~/test-support/signed-whatsapp.test-fixture";
import { native, nativeHostedPlatform } from "~/test-support/user-store.test-fixture";
import { erasureRegistryName } from "~/erasure/erasure-contract";
import { participantCleanupUrl } from "~/erasure-store/erasure-store-contract";

const secret = "callback-fixture-secret";

const caller = "CO.Newcomer";

const SentMessage = Schema.Union([
  Schema.Struct({
    id: Schema.String,
    recipient: Schema.String,
    type: Schema.Literal("text"),
    text: Schema.Struct({ body: Schema.String }),
  }),
  Schema.Struct({
    id: Schema.String,
    recipient: Schema.String,
    type: Schema.Literal("interactive"),
    interactive: Schema.Struct({
      body: Schema.Struct({ text: Schema.String }),
      action: Schema.Struct({
        buttons: Schema.Array(Schema.Struct({ reply: Schema.Struct({ title: Schema.String }) })),
      }),
    }),
  }),
]);

const RecordedSend = Schema.Struct({
  id: Schema.String,
  body: Schema.Record(Schema.String, Schema.Json),
});

type SendOptions = Partial<Omit<Parameters<typeof inboundWith>[1], "content">>;

type ShownMessage = Readonly<{ body: string; buttons: ReadonlyArray<string> }>;

const setup = Effect.gen(function* () {
  const runtime = yield* (yield* nativeHostedPlatform)();

  const provider = (yield* native(() =>
    runtime.getDurableObjectNamespace("CONTROL", "hosted-provider")
  )).getByName("provider");

  const directory = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "Directory", { name: "directory-v1" })
  );

  const outbound = Effect.fn(function* (recipient: string) {
    const recorded = yield* Schema.decodeUnknownEffect(Schema.Array(RecordedSend))(
      yield* native(() =>
        provider.fetch("https://fixture.invalid/kapso").then((reply) => reply.json())
      )
    );

    const messages = yield* Effect.forEach(recorded, (sent) =>
      Schema.decodeUnknownEffect(SentMessage)({ ...sent.body, id: sent.id })
    );

    return messages.filter((message) => message.recipient === recipient);
  });

  const send = Effect.fn(function* (content: InboundContent, options: SendOptions = {}) {
    const response = yield* inboundWith(runtime, { caller, secret, ...options, content });
    yield* native(() => response.arrayBuffer());

    return response.status;
  });

  const outboundAfter = Effect.fn(function* (recipient: string, count: number) {
    return yield* outbound(recipient).pipe(
      Effect.filterOrFail(
        (messages) => messages.length >= count,
        () => "pending" as const
      ),
      Effect.retry({ times: 200, schedule: Schedule.spaced("50 millis") })
    );
  });

  const routes = native(() => directory.exec("SELECT count(*) AS n FROM whatsapp_routes"));

  return { runtime, provider, directory, outbound, outboundAfter, send, routes };
});

const text = (body: string): InboundContent => ({ type: "text", text: { body } });

const acepto: InboundContent = {
  type: "interactive",
  interactive: {
    type: "button_reply",
    button_reply: { id: "fidy-consent-accept", title: "Acepto" },
  },
};

const RegisteredUser = Schema.Array(Schema.Struct({ user_id: Schema.String }));

const registered = Effect.fn(function* (
  { runtime, directory }: Effect.Success<typeof setup>,
  bsuid: string = caller
) {
  const [route] = yield* Schema.decodeUnknownEffect(RegisteredUser)(
    yield* native(() =>
      directory.exec("SELECT user_id FROM whatsapp_routes WHERE bsuid=? AND established=1", bsuid)
    )
  );

  if (route === undefined) return yield* Effect.die("Missing registered caller");

  const store = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "UserStore", { name: route.user_id })
  );

  return { userId: route.user_id, store };
});

const signupEvidence = Effect.fn(function* (subject: Effect.Success<typeof setup>) {
  const { store } = yield* registered(subject);

  return yield* native(() =>
    store.exec(
      "SELECT (SELECT count(*) FROM users) AS users,(SELECT count(*) FROM consent_history) AS consents"
    )
  );
});

const onboardingEvidence =
  "SELECT (SELECT trial_ends_at_ms-trial_started_at_ms FROM users) AS trial,(SELECT whatsapp_bsuid FROM users) AS identity,(SELECT count(*) FROM provider_credentials) AS providers,(SELECT count(*) FROM backup_recovery_credentials) AS recovery,(SELECT json_extract(disclosure_json,'$.revision') FROM consent_history WHERE record_type='processing_grant') AS revision,(SELECT disclosure_message_id FROM consent_history) AS disclosure,(SELECT decision_message_id FROM consent_history) AS decision,(SELECT count(*) FROM transactions) AS transactions";

const invitationOf = (message: typeof SentMessage.Type): ShownMessage =>
  message.type === "interactive"
    ? {
        body: message.interactive.body.text,
        buttons: message.interactive.action.buttons.map(({ reply }) => reply.title),
      }
    : { body: message.text.body, buttons: [] };

const photo: InboundContent = {
  type: "image",
  image: { id: "media.photo", caption: "almuerzo 25 mil" },
};

const voiceNote: InboundContent = {
  type: "audio",
  audio: { id: "media.voice" },
  kapso: { transcript: { text: "almuerzo 25 mil" } },
};

const firstMessages: ReadonlyArray<readonly [string, InboundContent]> = [
  ["typed refusal", { type: "text", text: { body: "no" } }],
  ["photo", photo],
  ["voice note", voiceNote],
  ["unusable voice note", { type: "audio", audio: { id: "media.silent" } }],
  ["document", { type: "document", document: { id: "media.pdf", filename: "extracto.pdf" } }],
  ["sticker", { type: "sticker", sticker: { id: "media.sticker" } }],
  ["video", { type: "video", video: { id: "media.video" } }],
  ["location", { type: "location", location: { latitude: 4.6, longitude: -74.08 } }],
  ["contact card", { type: "contacts", contacts: [{ name: { formatted_name: "Ana" } }] }],
  ["reaction", { type: "reaction", reaction: { message_id: "wamid.any", emoji: "👍" } }],
];

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  test.effect.each(firstMessages)(
    "answers an unknown caller's first %s with the invitation without processing its content",
    ([, content]) =>
      Effect.gen(function* () {
        const { send, outbound, routes } = yield* setup;

        expect(yield* send(content)).toBe(200);
        expect((yield* outbound(caller)).map(invitationOf)).toEqual([
          { body: whatsappSignupDisclosure().text, buttons: ["Acepto"] },
        ]);
        expect(yield* routes).toEqual([{ n: 0 }]);
      })
  );

  test.effect(
    "answers an unknown caller's first text with the WhatsApp Consent disclosure and an Acepto button, creating no User",
    () =>
      Effect.gen(function* () {
        const { send, outbound, routes } = yield* setup;

        expect(yield* send(text("Hola"))).toBe(200);

        const messages = yield* outbound(caller);
        expect(messages.map(invitationOf)).toEqual([
          { body: whatsappSignupDisclosure().text, buttons: ["Acepto"] },
        ]);
        expect(whatsappSignupDisclosure().text).toContain(
          whatsappSignupDisclosure().policy.publicUrl
        );
        expect(yield* routes).toEqual([{ n: 0 }]);
      })
  );
  test.effect(
    "resends the invitation for each new message before acceptance but never for a redelivered one",
    () =>
      Effect.gen(function* () {
        const { send, outbound } = yield* setup;
        const first = { message: "wamid.first" };

        expect(yield* send(text("Hola"), first)).toBe(200);
        expect(yield* send(text("Hola"), first)).toBe(200);
        expect(yield* send(photo)).toBe(200);
        expect(yield* send(text("¿Hola?"))).toBe(200);

        expect((yield* outbound(caller)).map(invitationOf)).toEqual(
          Array.from({ length: 3 }, () => ({
            body: whatsappSignupDisclosure().text,
            buttons: ["Acepto"],
          }))
        );
      })
  );
  test.effect(
    "answers a typed acceptance with the instructions to tap Acepto and a typed refusal with an acknowledgement, creating no User",
    () =>
      Effect.gen(function* () {
        const { send, outbound, routes } = yield* setup;

        expect(yield* send(text("Hola"))).toBe(200);
        expect(yield* send(text("Acepto"))).toBe(200);
        expect(yield* send(text("No acepto"))).toBe(200);
        expect(yield* send(text("Hola de nuevo"))).toBe(200);

        const messages = yield* outbound(caller);
        expect(messages.map(invitationOf).map(({ buttons }) => buttons)).toEqual([
          ["Acepto"],
          ["Acepto"],
          [],
          ["Acepto"],
        ]);
        expect(messages.map(invitationOf)[1]?.body).toContain(
          "Toca «Acepto» para crear tu cuenta. Escribir un mensaje no cuenta como aceptación."
        );
        expect(messages.map(invitationOf)[2]?.body).toBe(
          "Entendido, no creé tu cuenta. Si cambias de opinión, escríbeme cuando quieras."
        );
        expect(yield* routes).toEqual([{ n: 0 }]);
      })
  );
  test.effect.each([
    "Vincular Google: persona@example.com [24000000-0000-4000-8000-000000000123]",
    "No vincular Microsoft: persona@example.com [24000000-0000-4000-8000-000000000123]",
    "Confirmo asociación 24000000-0000-4000-8000-000000000123",
  ])(
    "answers the retired association message %s with the invitation, never a browser link",
    (body) =>
      Effect.gen(function* () {
        const { send, outbound, routes } = yield* setup;

        expect(yield* send(text(body))).toBe(200);
        expect((yield* outbound(caller)).map(invitationOf)).toEqual([
          { body: whatsappSignupDisclosure().text, buttons: ["Acepto"] },
        ]);
        expect(whatsappSignupDisclosure().text).not.toContain("/login");
        expect(yield* routes).toEqual([{ n: 0 }]);
      })
  );
  test.effect(
    "creates the User, ConsentRecord, TrialPeriod and WhatsAppIdentity from the Acepto button and invites a first expense",
    () =>
      Effect.gen(function* () {
        const subject = yield* setup;
        const { send, outbound, outboundAfter } = subject;
        const now = yield* Clock.currentTimeMillis;

        expect(yield* send(voiceNote)).toBe(200);
        const [invitation] = yield* outbound(caller);

        if (invitation === undefined) return yield* Effect.die("Missing invitation");

        const accepted = { reply: invitation.id, message: "wamid.accept", occurredMs: now + 2000 };
        expect(yield* send(acepto, accepted)).toBe(200);

        const messages = yield* outboundAfter(caller, 2);
        expect(messages).toHaveLength(2);
        expect(messages.map(invitationOf)[1]?.body).toContain("Prueba: *almuerzo 25 mil*");

        const { store } = yield* registered(subject);
        expect(yield* native(() => store.exec(onboardingEvidence))).toEqual([
          {
            trial: 604800000,
            identity: caller,
            providers: 0,
            recovery: 0,
            revision: whatsappSignupDisclosure().revision,
            disclosure: invitation.id,
            decision: "wamid.accept",
            transactions: 0,
          },
        ]);
      })
  );
  test.effect(
    "sends the welcome once the Directory establishes the new User's route, once across redelivered Acepto",
    () =>
      Effect.gen(function* () {
        const { runtime, directory, send, outbound, outboundAfter } = yield* setup;
        const now = yield* Clock.currentTimeMillis;

        expect(yield* send(text("Hola"))).toBe(200);
        const [invitation] = yield* outbound(caller);

        if (invitation === undefined) return yield* Effect.die("Missing invitation");

        const accepted = { reply: invitation.id, message: "wamid.accept", occurredMs: now + 2000 };
        yield* native(() =>
          directory.exec(
            "CREATE TRIGGER refuse_established BEFORE UPDATE OF established ON whatsapp_routes BEGIN SELECT RAISE(ABORT,'offline'); END"
          )
        );
        expect(yield* send(acepto, accepted)).toBe(200);
        expect(
          yield* native(() =>
            directory.exec(
              "SELECT (SELECT count(*) FROM whatsapp_routes WHERE committed=1) AS committed,(SELECT count(*) FROM whatsapp_routes WHERE established=1) AS established"
            )
          )
        ).toEqual([{ committed: 1, established: 0 }]);

        const [reserved] = yield* Schema.decodeUnknownEffect(RegisteredUser)(
          yield* native(() => directory.exec("SELECT user_id FROM whatsapp_routes"))
        );

        if (reserved === undefined) return yield* Effect.die("Missing reservation");

        const store = yield* native(() =>
          runtime.unsafeGetDurableObjectStorage("core", "UserStore", { name: reserved.user_id })
        );

        expect(yield* outbound(caller)).toHaveLength(1);
        yield* native(() => directory.exec("DROP TRIGGER refuse_established"));
        expect(yield* send(text("Hola"), { message: "wamid.member", occurredMs: now + 2500 })).toBe(
          202
        );

        yield* native(() =>
          store.exec("SELECT 1 FROM whatsapp_notices WHERE kind='Welcome' AND attempts>0")
        ).pipe(
          Effect.filterOrFail(
            (rows) => rows.length > 0,
            () => "pending" as const
          ),
          Effect.retry({ times: 200, schedule: Schedule.spaced("50 millis") })
        );

        expect(yield* send(acepto, accepted)).toBe(200);
        expect(yield* send(acepto, accepted)).toBe(200);

        const messages = (yield* outboundAfter(caller, 2)).map(invitationOf);
        expect(messages).toHaveLength(2);
        expect(messages[1]?.body).toContain("Prueba: *almuerzo 25 mil*");
      })
  );
  test.effect(
    "never resends a welcome whose send started, even when its delivery is uncertain",
    () =>
      Effect.gen(function* () {
        const subject = yield* setup;
        const { runtime, send, outbound, outboundAfter } = subject;
        const now = yield* Clock.currentTimeMillis;

        expect(yield* send(text("Hola"))).toBe(200);
        const [invitation] = yield* outbound(caller);

        if (invitation === undefined) return yield* Effect.die("Missing invitation");

        const accepted = { reply: invitation.id, message: "wamid.accept", occurredMs: now + 2000 };
        expect(yield* send(acepto, accepted)).toBe(200);
        expect(yield* outboundAfter(caller, 2)).toHaveLength(2);

        const { userId } = yield* registered(subject);

        const user = (yield* native(() =>
          runtime.getDurableObjectNamespace("USER_STORE", "core")
        )).getByName(userId);

        const alarm = yield* native(() =>
          user.fetch("https://fixture.invalid/clocked-alarm?now=" + (now + 3_600_000))
        );

        expect(alarm.status).toBe(204);
        expect((yield* outbound(caller)).map(invitationOf).map(({ buttons }) => buttons)).toEqual([
          ["Acepto"],
          [],
        ]);
      })
  );
  test.effect(
    "never starts signup again for a WhatsAppIdentity that already belongs to a User",
    () =>
      Effect.gen(function* () {
        const subject = yield* setup;
        const { send, outbound, outboundAfter } = subject;
        const now = yield* Clock.currentTimeMillis;

        expect(yield* send(text("Hola"))).toBe(200);
        const [invitation] = yield* outbound(caller);

        if (invitation === undefined) return yield* Effect.die("Missing invitation");

        const accepted = { reply: invitation.id, message: "wamid.accept", occurredMs: now + 2000 };
        expect(yield* send(acepto, accepted)).toBe(200);
        expect(yield* send(acepto, accepted)).toBe(200);
        expect(yield* send(acepto, { ...accepted, message: "wamid.again" })).toBe(200);
        expect(yield* send(text("almuerzo 25 mil"), { occurredMs: now + 3000 })).toBe(202);

        expect(
          (yield* outboundAfter(caller, 2)).map(invitationOf).map(({ buttons }) => buttons)
        ).toEqual([["Acepto"], []]);
        const { store } = yield* registered(subject);
        expect(
          yield* native(() =>
            store.exec(
              "SELECT (SELECT count(*) FROM users) AS users,(SELECT count(*) FROM consent_history) AS consents"
            )
          )
        ).toEqual([{ users: 1, consents: 1 }]);
      })
  );
  test.effect(
    "keeps a committed signup reservation bound and routes the caller to the existing User when establishment fails",
    () =>
      Effect.gen(function* () {
        const subject = yield* setup;
        const { runtime, directory, send, outbound, outboundAfter } = subject;
        const now = yield* Clock.currentTimeMillis;

        expect(yield* send(text("Hola"))).toBe(200);
        const [invitation] = yield* outbound(caller);

        if (invitation === undefined) return yield* Effect.die("Missing invitation");

        yield* native(() =>
          directory.exec(
            "CREATE TRIGGER refuse_established BEFORE UPDATE OF established ON whatsapp_routes BEGIN SELECT RAISE(ABORT,'offline'); END"
          )
        );

        const accepted = { reply: invitation.id, message: "wamid.accept", occurredMs: now + 2000 };
        expect(yield* send(acepto, accepted)).toBe(200);
        expect(
          yield* native(() =>
            directory.exec(
              "SELECT count(*) AS routes,(SELECT count(*) FROM whatsapp_routes WHERE committed=1) AS committed,(SELECT count(*) FROM whatsapp_routes WHERE established=1) AS established FROM whatsapp_routes"
            )
          )
        ).toEqual([{ routes: 1, committed: 1, established: 0 }]);

        const [reserved] = yield* Schema.decodeUnknownEffect(RegisteredUser)(
          yield* native(() => directory.exec("SELECT user_id FROM whatsapp_routes"))
        );

        if (reserved === undefined) return yield* Effect.die("Missing reservation");

        const store = yield* native(() =>
          runtime.unsafeGetDurableObjectStorage("core", "UserStore", { name: reserved.user_id })
        );

        const evidence =
          "SELECT (SELECT count(*) FROM users) AS users,(SELECT count(*) FROM consent_history) AS consents,(SELECT trial_ends_at_ms-trial_started_at_ms FROM users) AS trial,(SELECT whatsapp_bsuid FROM users) AS identity";

        expect(yield* native(() => store.exec(evidence))).toEqual([
          { users: 1, consents: 1, trial: 604800000, identity: caller },
        ]);

        yield* native(() => directory.exec("DROP TRIGGER refuse_established"));
        yield* native(() =>
          directory.exec("UPDATE whatsapp_consent_exchanges SET expires_at_ms=1")
        );

        const owner = (yield* native(() =>
          runtime.getDurableObjectNamespace("DIRECTORY", "core")
        )).getByName("directory-v1");

        expect(
          (yield* native(() => owner.fetch("https://fixture.invalid/clocked-alarm"))).status
        ).toBe(204);
        expect(
          yield* native(() =>
            directory.exec(
              "SELECT count(*) AS routes,(SELECT count(*) FROM whatsapp_routes WHERE committed=1) AS committed,(SELECT count(*) FROM whatsapp_routes WHERE established=1) AS established FROM whatsapp_routes"
            )
          )
        ).toEqual([{ routes: 1, committed: 1, established: 1 }]);

        expect(yield* send(text("Hola de nuevo"), { occurredMs: now + 3000 })).toBe(202);

        const [welcome] = yield* Schema.decodeUnknownEffect(
          Schema.Array(Schema.Struct({ due_ms: Schema.Int }))
        )(
          yield* native(() =>
            store.exec(
              "SELECT due_ms FROM whatsapp_notices WHERE kind='Welcome' AND outcome IS NULL AND started_ms IS NULL"
            )
          )
        );

        const user = (yield* native(() =>
          runtime.getDurableObjectNamespace("USER_STORE", "core")
        )).getByName(reserved.user_id);

        const instant = Math.max(welcome?.due_ms ?? 0, yield* Clock.currentTimeMillis);
        expect(
          (yield* native(() => user.fetch("https://fixture.invalid/clocked-alarm?now=" + instant)))
            .status
        ).toBe(204);

        const messages = (yield* outboundAfter(caller, 2)).map(invitationOf);
        expect(
          messages.filter(({ body }) => body === whatsappSignupDisclosure().text)
        ).toHaveLength(1);
        expect(yield* native(() => store.exec(evidence))).toEqual([
          { users: 1, consents: 1, trial: 604800000, identity: caller },
        ]);
      })
  );
  test.effect(
    "recovers a committed route whose User creation response was lost without another signup",
    () =>
      Effect.gen(function* () {
        const subject = yield* setup;
        const { directory, send, outbound, outboundAfter } = subject;
        const now = yield* Clock.currentTimeMillis;

        expect(yield* send(text("Hola"))).toBe(200);
        const [invitation] = yield* outbound(caller);

        if (invitation === undefined) return yield* Effect.die("Missing invitation");

        expect(
          yield* send(acepto, {
            reply: invitation.id,
            message: "wamid.accept",
            occurredMs: now + 2000,
          })
        ).toBe(200);
        const { userId, store } = yield* registered(subject);

        yield* native(() =>
          directory.exec(
            "UPDATE whatsapp_routes SET established=0,confirmed=0 WHERE user_id=?",
            userId
          )
        );

        expect(
          yield* send(text("Hola otra vez"), {
            message: "wamid.recover",
            occurredMs: now + 3000,
          })
        ).toBe(202);
        expect(
          yield* native(() =>
            directory.exec("SELECT count(*) AS n FROM whatsapp_routes WHERE established=1")
          )
        ).toEqual([{ n: 1 }]);

        const messages = (yield* outboundAfter(caller, 2)).map(invitationOf);
        expect(
          messages.filter(({ body }) => body === whatsappSignupDisclosure().text)
        ).toHaveLength(1);
        expect(
          yield* native(() =>
            store.exec(
              "SELECT (SELECT count(*) FROM users) AS users,(SELECT count(*) FROM consent_history) AS consents"
            )
          )
        ).toEqual([{ users: 1, consents: 1 }]);
      })
  );
  test.effect("retries a pinned signup create on the Directory alarm", () =>
    Effect.gen(function* () {
      const subject = yield* setup;
      const { runtime, directory, send, outbound } = subject;
      const now = yield* Clock.currentTimeMillis;

      const maintenance = yield* native(() =>
        runtime.unsafeGetDurableObjectStorage("core", "Maintenance", {
          name: "core-maintenance-v1",
        })
      );

      expect(yield* send(text("Hola"))).toBe(200);
      const [invitation] = yield* outbound(caller);

      if (invitation === undefined) return yield* Effect.die("Missing invitation");

      yield* native(() =>
        maintenance.exec(
          "CREATE TRIGGER refuse_lifetime BEFORE INSERT ON lifetime_registry BEGIN SELECT RAISE(ABORT,'offline'); END"
        )
      );
      expect(
        yield* send(acepto, {
          reply: invitation.id,
          message: "wamid.accept",
          occurredMs: now + 2000,
        })
      ).toBe(503);
      yield* native(() => maintenance.exec("DROP TRIGGER refuse_lifetime"));

      const [pinned] = yield* Schema.decodeUnknownEffect(RegisteredUser)(
        yield* native(() =>
          directory.exec(
            "SELECT user_id FROM whatsapp_routes WHERE committed=1 AND confirmed=0 AND established=0"
          )
        )
      );

      if (pinned === undefined) return yield* Effect.die("Missing pinned route");

      const store = yield* native(() =>
        runtime.unsafeGetDurableObjectStorage("core", "UserStore", { name: pinned.user_id })
      );

      yield* native(() => directory.exec("UPDATE whatsapp_routes SET retry_at_ms=1"));

      const owner = (yield* native(() =>
        runtime.getDurableObjectNamespace("DIRECTORY", "core")
      )).getByName("directory-v1");

      expect(
        (yield* native(() => owner.fetch("https://fixture.invalid/clocked-alarm"))).status
      ).toBe(204);
      expect(
        yield* native(() => directory.exec("SELECT count(*) AS n FROM whatsapp_routes"))
      ).toEqual([{ n: 1 }]);
      expect(
        yield* native(() =>
          directory.exec("SELECT established FROM whatsapp_routes WHERE user_id=?", pinned.user_id)
        )
      ).toEqual([{ established: 1 }]);
      expect(
        yield* native(() =>
          store.exec(
            "SELECT (SELECT count(*) FROM users) AS users,(SELECT count(*) FROM consent_history) AS consents"
          )
        )
      ).toEqual([{ users: 1, consents: 1 }]);
    })
  );
  test.effect(
    "establishes a pinned route after a lost signup response even though the disclosure revision changed",
    () =>
      Effect.gen(function* () {
        const subject = yield* setup;
        const { runtime, directory, send, outbound } = subject;
        const now = yield* Clock.currentTimeMillis;

        expect(yield* send(text("Hola"))).toBe(200);
        const [invitation] = yield* outbound(caller);

        if (invitation === undefined) return yield* Effect.die("Missing invitation");

        expect(
          yield* send(acepto, {
            reply: invitation.id,
            message: "wamid.accept",
            occurredMs: now + 2000,
          })
        ).toBe(200);
        const { userId, store } = yield* registered(subject);

        yield* native(() =>
          directory.exec(
            "UPDATE whatsapp_routes SET established=0,confirmed=0,retry_at_ms=1 WHERE user_id=?",
            userId
          )
        );
        yield* native(() =>
          directory.exec(
            "UPDATE whatsapp_consent_exchanges SET disclosure_json=json_set(disclosure_json,'$.revision','whatsapp-signup-2026-01-01') WHERE id=(SELECT attempt_id FROM whatsapp_routes WHERE user_id=?)",
            userId
          )
        );

        const owner = (yield* native(() =>
          runtime.getDurableObjectNamespace("DIRECTORY", "core")
        )).getByName("directory-v1");

        expect(
          (yield* native(() => owner.fetch("https://fixture.invalid/clocked-alarm"))).status
        ).toBe(204);
        expect(
          yield* native(() =>
            directory.exec(
              "SELECT (SELECT count(*) FROM whatsapp_routes) AS routes,(SELECT count(*) FROM whatsapp_routes WHERE established=1) AS established FROM whatsapp_routes"
            )
          )
        ).toEqual([{ routes: 1, established: 1 }]);
        expect(
          yield* native(() =>
            store.exec(
              "SELECT (SELECT count(*) FROM users) AS users,(SELECT count(*) FROM consent_history) AS consents"
            )
          )
        ).toEqual([{ users: 1, consents: 1 }]);
      })
  );
  test.effect("defers a pinned signup when its confirmation write fails", () =>
    Effect.gen(function* () {
      const subject = yield* setup;
      const { runtime, directory, send, outbound } = subject;
      const now = yield* Clock.currentTimeMillis;

      expect(yield* send(text("Hola"))).toBe(200);
      const [invitation] = yield* outbound(caller);

      if (invitation === undefined) return yield* Effect.die("Missing invitation");

      expect(
        yield* send(acepto, {
          reply: invitation.id,
          message: "wamid.accept",
          occurredMs: now + 2000,
        })
      ).toBe(200);
      const { userId } = yield* registered(subject);

      yield* native(() =>
        directory.exec(
          "UPDATE whatsapp_routes SET established=0,confirmed=0,retry_at_ms=1 WHERE user_id=?",
          userId
        )
      );
      yield* native(() =>
        directory.exec(
          "CREATE TRIGGER refuse_confirm BEFORE UPDATE OF confirmed ON whatsapp_routes BEGIN SELECT RAISE(ABORT,'offline'); END"
        )
      );

      const owner = (yield* native(() =>
        runtime.getDurableObjectNamespace("DIRECTORY", "core")
      )).getByName("directory-v1");

      expect(
        (yield* native(() => owner.fetch("https://fixture.invalid/clocked-alarm"))).status
      ).toBe(204);
      expect(
        yield* native(() =>
          directory.exec(
            "SELECT retry_attempts,retry_at_ms>? AS later FROM whatsapp_routes WHERE user_id=?",
            now,
            userId
          )
        )
      ).toEqual([{ retry_attempts: 1, later: 1 }]);

      yield* native(() => directory.exec("DROP TRIGGER refuse_confirm"));
      yield* native(() =>
        directory.exec("UPDATE whatsapp_routes SET retry_at_ms=1 WHERE user_id=?", userId)
      );
      expect(
        (yield* native(() => owner.fetch("https://fixture.invalid/clocked-alarm"))).status
      ).toBe(204);
      expect(
        yield* native(() =>
          directory.exec("SELECT established FROM whatsapp_routes WHERE user_id=?", userId)
        )
      ).toEqual([{ established: 1 }]);
    })
  );
  test.effect(
    "keeps a pinned route whose accepted exchange disappeared instead of releasing it",
    () =>
      Effect.gen(function* () {
        const subject = yield* setup;
        const { runtime, directory, send, outbound } = subject;
        const now = yield* Clock.currentTimeMillis;

        expect(yield* send(text("Hola"))).toBe(200);
        const [invitation] = yield* outbound(caller);

        if (invitation === undefined) return yield* Effect.die("Missing invitation");

        expect(
          yield* send(acepto, {
            reply: invitation.id,
            message: "wamid.accept",
            occurredMs: now + 2000,
          })
        ).toBe(200);
        const { userId } = yield* registered(subject);

        yield* native(() =>
          directory.exec(
            "UPDATE whatsapp_routes SET established=0,confirmed=0,retry_at_ms=1 WHERE user_id=?",
            userId
          )
        );
        yield* native(() =>
          directory.exec(
            "DELETE FROM whatsapp_consent_exchanges WHERE id=(SELECT attempt_id FROM whatsapp_routes WHERE user_id=?)",
            userId
          )
        );

        const owner = (yield* native(() =>
          runtime.getDurableObjectNamespace("DIRECTORY", "core")
        )).getByName("directory-v1");

        expect(
          (yield* native(() => owner.fetch("https://fixture.invalid/clocked-alarm"))).status
        ).toBe(204);
        expect(
          yield* native(() =>
            directory.exec(
              "SELECT (SELECT count(*) FROM whatsapp_routes) AS routes,(SELECT count(*) FROM whatsapp_routes WHERE established=1) AS established,(SELECT count(*) FROM whatsapp_consent_exchanges) AS exchanges,(SELECT retry_attempts FROM whatsapp_routes) AS retry_attempts,(SELECT retry_at_ms>? FROM whatsapp_routes) AS later FROM whatsapp_routes",
              now
            )
          )
        ).toEqual([{ routes: 1, established: 0, exchanges: 0, retry_attempts: 1, later: 1 }]);
      })
  );
  test.effect("defers a failed pinned signup create with backoff", () =>
    Effect.gen(function* () {
      const subject = yield* setup;
      const { runtime, directory, send, outbound } = subject;
      const now = yield* Clock.currentTimeMillis;

      const maintenance = yield* native(() =>
        runtime.unsafeGetDurableObjectStorage("core", "Maintenance", {
          name: "core-maintenance-v1",
        })
      );

      expect(yield* send(text("Hola"))).toBe(200);
      const [invitation] = yield* outbound(caller);

      if (invitation === undefined) return yield* Effect.die("Missing invitation");

      yield* native(() =>
        maintenance.exec(
          "CREATE TRIGGER refuse_lifetime BEFORE INSERT ON lifetime_registry BEGIN SELECT RAISE(ABORT,'offline'); END"
        )
      );
      expect(
        yield* send(acepto, {
          reply: invitation.id,
          message: "wamid.accept",
          occurredMs: now + 2000,
        })
      ).toBe(503);
      yield* native(() => directory.exec("UPDATE whatsapp_routes SET retry_at_ms=1"));

      const owner = (yield* native(() =>
        runtime.getDurableObjectNamespace("DIRECTORY", "core")
      )).getByName("directory-v1");

      expect(
        (yield* native(() => owner.fetch("https://fixture.invalid/clocked-alarm"))).status
      ).toBe(204);
      expect(
        yield* native(() =>
          directory.exec(
            "SELECT retry_attempts,(SELECT retry_at_ms>? FROM whatsapp_routes LIMIT 1) AS later FROM whatsapp_routes",
            now
          )
        )
      ).toEqual([{ retry_attempts: 1, later: 1 }]);
    })
  );
  test.effect("releases a refused pinned signup route and exchange", () =>
    Effect.gen(function* () {
      const subject = yield* setup;
      const { runtime, directory, send, outbound } = subject;
      const now = yield* Clock.currentTimeMillis;

      const maintenance = yield* native(() =>
        runtime.unsafeGetDurableObjectStorage("core", "Maintenance", {
          name: "core-maintenance-v1",
        })
      );

      expect(yield* send(text("Hola"))).toBe(200);
      const [invitation] = yield* outbound(caller);

      if (invitation === undefined) return yield* Effect.die("Missing invitation");

      yield* native(() =>
        maintenance.exec(
          "CREATE TRIGGER refuse_lifetime BEFORE INSERT ON lifetime_registry BEGIN SELECT RAISE(ABORT,'offline'); END"
        )
      );
      expect(
        yield* send(acepto, {
          reply: invitation.id,
          message: "wamid.accept",
          occurredMs: now + 2000,
        })
      ).toBe(503);
      yield* native(() => maintenance.exec("DROP TRIGGER refuse_lifetime"));

      const [pinned] = yield* Schema.decodeUnknownEffect(RegisteredUser)(
        yield* native(() => directory.exec("SELECT user_id FROM whatsapp_routes"))
      );

      if (pinned === undefined) return yield* Effect.die("Missing pinned route");

      const store = yield* native(() =>
        runtime.unsafeGetDurableObjectStorage("core", "UserStore", { name: pinned.user_id })
      );

      yield* native(() => directory.exec("UPDATE whatsapp_routes SET retry_at_ms=1"));
      yield* native(() =>
        directory.exec(
          "UPDATE whatsapp_consent_exchanges SET disclosure_json=json_set(disclosure_json,'$.revision','whatsapp-signup-2026-01-01')"
        )
      );

      const owner = (yield* native(() =>
        runtime.getDurableObjectNamespace("DIRECTORY", "core")
      )).getByName("directory-v1");

      expect(
        (yield* native(() => owner.fetch("https://fixture.invalid/clocked-alarm"))).status
      ).toBe(204);
      expect(
        yield* native(() =>
          directory.exec(
            "SELECT (SELECT count(*) FROM whatsapp_routes) AS routes,(SELECT count(*) FROM whatsapp_consent_exchanges) AS exchanges"
          )
        )
      ).toEqual([{ routes: 0, exchanges: 0 }]);
      expect(yield* native(() => store.exec("SELECT count(*) AS n FROM users"))).toEqual([
        { n: 0 },
      ]);
    })
  );
  test.effect("removes an expired unattached connection and its phone evidence on the alarm", () =>
    Effect.gen(function* () {
      const subject = yield* setup;
      const { runtime, send, outbound } = subject;
      const now = yield* Clock.currentTimeMillis;

      expect(yield* send(text("Hola"))).toBe(200);
      const [invitation] = yield* outbound(caller);

      if (invitation === undefined) return yield* Effect.die("Missing invitation");
      expect(
        yield* send(acepto, {
          reply: invitation.id,
          message: "wamid.accept",
          occurredMs: now + 2000,
        })
      ).toBe(200);
      const { userId, store } = yield* registered(subject);

      yield* native(() =>
        store.exec(
          "UPDATE users SET whatsapp_portfolio_id=NULL,whatsapp_bsuid=NULL,whatsapp_endpoint=NULL,whatsapp_verified_at_ms=NULL"
        )
      );
      yield* native(() =>
        store.exec(
          "INSERT INTO whatsapp_connections(user_id,session_id,code_digest,expires_at_ms,exchange_id,portfolio,bsuid,endpoint,phone_suffix,disclosure_json,disclosure_message,decision_message,decided_at_ms,decision_received_at_ms) VALUES(?,'session',? ,1,'exchange','portfolio','bsuid','endpoint','4567','{}','wamid.disclosure','wamid.decision',?,?)",
          userId,
          "a".repeat(64),
          now,
          now
        )
      );

      const user = (yield* native(() =>
        runtime.getDurableObjectNamespace("USER_STORE", "core")
      )).getByName(userId);

      const alarm = yield* native(() =>
        user.fetch("https://fixture.invalid/clocked-alarm?now=" + (now + 7_200_000))
      );

      expect(alarm.status).toBe(204);
      expect(
        yield* native(() =>
          store.exec(
            "SELECT (SELECT count(*) FROM whatsapp_connections) AS connections,(SELECT count(*) FROM users WHERE whatsapp_bsuid IS NOT NULL) AS attached"
          )
        )
      ).toEqual([{ connections: 0, attached: 0 }]);
    })
  );
  test.effect.each([
    ["Processing Consent is withdrawn", "processing"],
    ["an erasure starts", "erasure"],
  ] as const)("sends no Notice when %s before its delivery", ([, kind]) =>
    Effect.gen(function* () {
      const subject = yield* setup;
      const { runtime, send, outbound } = subject;
      const now = yield* Clock.currentTimeMillis;

      expect(yield* send(text("Hola"))).toBe(200);
      const [invitation] = yield* outbound(caller);

      if (invitation === undefined) return yield* Effect.die("Missing invitation");
      expect(
        yield* send(acepto, {
          reply: invitation.id,
          message: "wamid.accept",
          occurredMs: now + 2000,
        })
      ).toBe(200);
      const { userId, store } = yield* registered(subject);

      yield* native(() =>
        store.exec(
          'INSERT INTO whatsapp_notices(id,user_id,kind,natural_key,notice_json,correlation,staged_ms,not_before_ms,expires_ms,retain_until_ms,due_ms) VALUES(\'guard-notice\',?,\'ManualForwardOutcome\',\'guard\',\'{"_tag":"ManualForwardOutcome","receipt":"10000000-0000-4000-8000-000000000902","text":"Mensaje de prueba"}\',\'10000000-0000-4000-8000-000000000901\',?,?,?,?,?)',
          userId,
          now,
          now,
          now + 3_600_000,
          now + 3_600_000,
          now
        )
      );
      yield* native(() =>
        kind === "erasure"
          ? store.exec(
              "INSERT INTO erasure_requests(id,user_id,state) VALUES('guard-erasure',?,'Draining')",
              userId
            )
          : store.exec(
              "INSERT INTO consent_history(id,user_id,record_type,occurred_at_ms) VALUES('guard-withdrawal',?,'processing_withdrawal',?)",
              userId,
              now
            )
      );

      const user = (yield* native(() =>
        runtime.getDurableObjectNamespace("USER_STORE", "core")
      )).getByName(userId);

      const alarm = yield* native(() =>
        user.fetch("https://fixture.invalid/clocked-alarm?now=" + (now + 1000))
      );

      expect(alarm.status).toBe(204);
      expect(
        (yield* outbound(caller))
          .map(invitationOf)
          .some(({ body }) => body.includes("Mensaje de prueba"))
      ).toBe(false);
      expect(
        yield* native(() =>
          store.exec("SELECT outcome FROM whatsapp_notices WHERE id='guard-notice'")
        )
      ).toEqual([{ outcome: kind === "erasure" ? "withdrawn" : null }]);
    })
  );
  test.effect(
    "creates nothing when acceptance fails part-way and completes exactly once on redelivery",
    () =>
      Effect.gen(function* () {
        const subject = yield* setup;
        const { runtime, directory, send, outbound, outboundAfter } = subject;
        const now = yield* Clock.currentTimeMillis;

        const maintenance = yield* native(() =>
          runtime.unsafeGetDurableObjectStorage("core", "Maintenance", {
            name: "core-maintenance-v1",
          })
        );

        expect(yield* send(text("Hola"))).toBe(200);
        const [invitation] = yield* outbound(caller);

        if (invitation === undefined) return yield* Effect.die("Missing invitation");

        const accepted = { reply: invitation.id, message: "wamid.accept", occurredMs: now + 2000 };
        yield* native(() =>
          maintenance.exec(
            "CREATE TRIGGER refuse_lifetime BEFORE INSERT ON lifetime_registry BEGIN SELECT RAISE(ABORT,'offline'); END"
          )
        );
        expect(yield* send(acepto, accepted)).toBe(503);
        yield* native(() => maintenance.exec("DROP TRIGGER refuse_lifetime"));

        const [reserved] = yield* Schema.decodeUnknownEffect(RegisteredUser)(
          yield* native(() =>
            directory.exec("SELECT user_id FROM whatsapp_routes WHERE established=0")
          )
        );

        if (reserved === undefined) return yield* Effect.die("Missing reservation");

        const store = yield* native(() =>
          runtime.unsafeGetDurableObjectStorage("core", "UserStore", { name: reserved.user_id })
        );

        const created = native(() =>
          store.exec(
            "SELECT (SELECT count(*) FROM users) AS users,(SELECT count(*) FROM consent_history) AS consents"
          )
        );

        yield* native(() =>
          store.exec(
            "CREATE TRIGGER refuse_consent BEFORE INSERT ON consent_history BEGIN SELECT RAISE(ABORT,'offline'); END"
          )
        );
        expect(yield* send(acepto, accepted)).toBe(503);
        expect(yield* created).toEqual([{ users: 0, consents: 0 }]);
        expect(yield* outbound(caller)).toHaveLength(1);

        yield* native(() => store.exec("DROP TRIGGER refuse_consent"));
        expect(yield* send(acepto, accepted)).toBe(200);
        expect(yield* send(acepto, accepted)).toBe(200);
        expect(yield* created).toEqual([{ users: 1, consents: 1 }]);
        expect(
          (yield* outboundAfter(caller, 2)).map(invitationOf).map(({ buttons }) => buttons)
        ).toEqual([["Acepto"], []]);
        expect((yield* registered(subject)).userId).toBe(reserved.user_id);
      })
  );
  test.effect.each([
    ["per-caller", "wa:15:123456789012345" + caller, 6],
    ["global", "whatsapp-sends", 1000],
  ] as const)("refuses the invitation once the %s send limit is spent", ([, scope, limit]) =>
    Effect.gen(function* () {
      const { directory, send, outbound } = yield* setup;

      yield* native(() =>
        directory.exec(
          "WITH RECURSIVE n(i) AS(VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<?) INSERT INTO bootstrap_admissions(scope,expires_at_ms) SELECT ?,4102444800000 FROM n",
          limit,
          scope
        )
      );

      expect(yield* send(text("Hola"))).toBe(429);
      expect(yield* outbound(caller)).toEqual([]);
    })
  );
  test.effect(
    "grants Consent only for the button on a delivered invitation, after it was sent, from its endpoint",
    () =>
      Effect.gen(function* () {
        const { send, outbound, routes } = yield* setup;
        const now = yield* Clock.currentTimeMillis;

        expect(yield* send(text("Hola"))).toBe(200);
        const [invitation] = yield* outbound(caller);

        if (invitation === undefined) return yield* Effect.die("Missing invitation");

        expect(yield* send(acepto, { reply: invitation.id, occurredMs: now - 60000 })).toBe(409);
        expect(
          yield* send(acepto, {
            reply: invitation.id,
            occurredMs: now + 2000,
            endpoint: "999999999999999",
          })
        ).toBe(409);
        expect(yield* send(acepto, { reply: "wamid.forged", occurredMs: now + 2000 })).toBe(200);
        expect(yield* send(acepto, { occurredMs: now + 2000 })).toBe(200);
        expect(yield* routes).toEqual([{ n: 0 }]);
        expect((yield* outbound(caller)).map(invitationOf).map(({ buttons }) => buttons)).toEqual([
          ["Acepto"],
          ["Acepto"],
          ["Acepto"],
        ]);
      })
  );
  test.effect(
    "refuses an Acepto from another caller replying to someone else's invitation and still lets its recipient accept",
    () =>
      Effect.gen(function* () {
        const subject = yield* setup;
        const { send, outbound, directory } = subject;
        const now = yield* Clock.currentTimeMillis;
        const intruder = "CO.Intruder";

        expect(yield* send(text("Hola"))).toBe(200);
        const [invitation] = yield* outbound(caller);

        if (invitation === undefined) return yield* Effect.die("Missing invitation");

        const hijack = {
          caller: intruder,
          reply: invitation.id,
          message: "wamid.hijack",
          occurredMs: now + 2000,
        };

        expect(yield* send(acepto, hijack)).toBe(200);
        expect((yield* outbound(intruder)).map(invitationOf)).toEqual([
          { body: whatsappSignupDisclosure().text, buttons: ["Acepto"] },
        ]);
        expect(yield* native(() => directory.exec("SELECT bsuid FROM whatsapp_routes"))).toEqual(
          []
        );

        const accepted = { reply: invitation.id, message: "wamid.accept", occurredMs: now + 3000 };
        expect(yield* send(acepto, accepted)).toBe(200);
        expect(yield* native(() => directory.exec("SELECT bsuid FROM whatsapp_routes"))).toEqual([
          { bsuid: caller },
        ]);
        const { store } = yield* registered(subject);
        expect(
          yield* native(() =>
            store.exec(
              "SELECT (SELECT whatsapp_bsuid FROM users) AS identity,(SELECT count(*) FROM consent_history) AS consents"
            )
          )
        ).toEqual([{ identity: caller, consents: 1 }]);
      })
  );
  test.effect.each([
    ["CO.Uncertain", 503, 200],
    ["CO.Rejected", 200, 409],
  ] as const)(
    "claims the invitation send for %s once and never resends it on redelivery",
    ([source, first, redelivered]) =>
      Effect.gen(function* () {
        const { send, routes } = yield* setup;
        const original = { caller: source, message: "wamid.unanswered" };

        expect(yield* send(text("Hola"), original)).toBe(first);
        expect(yield* send(text("Hola"), original)).toBe(redelivered);
        expect(yield* routes).toEqual([{ n: 0 }]);
      })
  );
  test.effect(
    "records the next expense sentence after acceptance as the User's first Transaction",
    () =>
      Effect.gen(function* () {
        const subject = yield* setup;
        const { send, outbound, provider } = subject;
        const now = yield* Clock.currentTimeMillis;

        expect(yield* send(text("Hola"))).toBe(200);
        const [invitation] = yield* outbound(caller);

        if (invitation === undefined) return yield* Effect.die("Missing invitation");
        expect(yield* send(acepto, { reply: invitation.id, occurredMs: now + 2000 })).toBe(200);

        const expense = {
          direction: "outflow",
          money: { amount: "25000", currency: "COP" },
          occurredAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
          notes: "Almuerzo",
        };

        yield* native(() =>
          provider.fetch("https://fixture.invalid/tools", {
            method: "POST",
            body: JSON.stringify([
              {
                name: "transactions__createTransaction",
                arguments: JSON.stringify({ payload: expense }),
              },
            ]),
          })
        );
        expect(yield* send(text("almuerzo 25 mil"), { occurredMs: now + 3000 })).toBe(202);
        yield* native(() => provider.fetch("https://fixture.invalid/release"));

        const { store } = yield* registered(subject);

        const recorded = yield* native(() =>
          store.exec("SELECT amount,currency,direction,notes FROM transactions")
        ).pipe(
          Effect.repeat({
            until: (rows) => rows.length > 0,
            times: 60,
            schedule: Schedule.spaced("100 millis"),
          })
        );

        expect(recorded).toEqual([
          { amount: "25000", currency: "COP", direction: "outflow", notes: "Almuerzo" },
        ]);
      })
  );
  test.effect("keeps one consistent outcome when «Acepto» and a typed refusal race", () =>
    Effect.gen(function* () {
      const subject = yield* setup;
      const { directory, send, outbound } = subject;
      const now = yield* Clock.currentTimeMillis;

      expect(yield* send(text("Hola"))).toBe(200);
      const [invitation] = yield* outbound(caller);

      if (invitation === undefined) return yield* Effect.die("Missing invitation");

      const [accepted, declined] = yield* Effect.all(
        [
          send(acepto, { reply: invitation.id, message: "wamid.accept", occurredMs: now + 2000 }),
          send(text("no"), { reply: invitation.id, message: "wamid.no", occurredMs: now + 2000 }),
        ],
        { concurrency: 2 }
      );

      expect(accepted).toBe(200);
      expect([200, 202]).toContain(declined);

      const [counts] = yield* Schema.decodeUnknownEffect(
        Schema.Array(
          Schema.Struct({
            routes: Schema.Int,
            established: Schema.Int,
            orphans: Schema.Int,
          })
        )
      )(
        yield* native(() =>
          directory.exec(
            "SELECT (SELECT count(*) FROM whatsapp_routes) AS routes,(SELECT count(*) FROM whatsapp_routes WHERE established=1) AS established,(SELECT count(*) FROM whatsapp_routes r WHERE NOT EXISTS(SELECT 1 FROM whatsapp_consent_exchanges e WHERE e.id=r.attempt_id)) AS orphans"
          )
        )
      );

      if (counts === undefined) return yield* Effect.die("Missing route counts");
      expect(counts.orphans).toBe(0);
      expect(counts.established).toBe(counts.routes);

      const identity = counts.established === 1 ? yield* signupEvidence(subject) : [];

      expect(identity).toEqual(counts.established === 1 ? [{ users: 1, consents: 1 }] : []);
    })
  );
  test.effect("creates one User and one welcome under concurrent Acepto taps", () =>
    Effect.gen(function* () {
      const subject = yield* setup;
      const { send, outbound, outboundAfter } = subject;
      const now = yield* Clock.currentTimeMillis;

      expect(yield* send(text("Hola"))).toBe(200);
      const [invitation] = yield* outbound(caller);

      if (invitation === undefined) return yield* Effect.die("Missing invitation");

      const taps = yield* Effect.forEach(
        ["wamid.tap-1", "wamid.tap-2"],
        (message) => send(acepto, { reply: invitation.id, message, occurredMs: now + 2000 }),
        { concurrency: 2 }
      );

      expect(taps).toEqual([200, 200]);
      expect(
        (yield* outboundAfter(caller, 2)).map(invitationOf).map(({ buttons }) => buttons)
      ).toEqual([["Acepto"], []]);
      const { store } = yield* registered(subject);
      expect(
        yield* native(() =>
          store.exec(
            "SELECT (SELECT count(*) FROM users) AS users,(SELECT count(*) FROM consent_history) AS consents"
          )
        )
      ).toEqual([{ users: 1, consents: 1 }]);
    })
  );
  test.effect.each([
    [
      "the disclosure revision changed",
      "UPDATE whatsapp_consent_exchanges SET disclosure_json=json_set(disclosure_json,'$.revision','whatsapp-signup-2026-01-01')",
    ],
    ["the exchange expired", "UPDATE whatsapp_consent_exchanges SET expires_at_ms=1"],
  ] as const)(
    "answers an Acepto with a fresh invitation and creates no User when %s",
    ([, aging]) =>
      Effect.gen(function* () {
        const { directory, send, outbound, routes } = yield* setup;
        const now = yield* Clock.currentTimeMillis;

        expect(yield* send(text("Hola"))).toBe(200);
        const [invitation] = yield* outbound(caller);

        if (invitation === undefined) return yield* Effect.die("Missing invitation");
        yield* native(() => directory.exec(aging));

        const accepted = { reply: invitation.id, message: "wamid.accept", occurredMs: now + 2000 };
        expect(yield* send(acepto, accepted)).toBe(200);
        expect((yield* outbound(caller)).map(invitationOf)).toEqual([
          { body: whatsappSignupDisclosure().text, buttons: ["Acepto"] },
          { body: whatsappSignupDisclosure().text, buttons: ["Acepto"] },
        ]);
        expect(yield* routes).toEqual([{ n: 0 }]);

        const [fresh] = (yield* outbound(caller)).slice(1);

        if (fresh === undefined) return yield* Effect.die("Missing fresh invitation");
        const again = { reply: fresh.id, message: "wamid.again", occurredMs: now + 3000 };
        expect(yield* send(acepto, again)).toBe(200);
        expect(
          yield* native(() =>
            directory.exec("SELECT count(*) AS n FROM whatsapp_routes WHERE established=1")
          )
        ).toEqual([{ n: 1 }]);
      })
  );
  test.effect(
    "releases the reserved route when the User refuses the commit, so the caller can start over",
    () =>
      Effect.gen(function* () {
        const { runtime, directory, send, outbound, routes } = yield* setup;
        const now = yield* Clock.currentTimeMillis;

        const maintenance = yield* native(() =>
          runtime.unsafeGetDurableObjectStorage("core", "Maintenance", {
            name: "core-maintenance-v1",
          })
        );

        expect(yield* send(text("Hola"))).toBe(200);
        const [invitation] = yield* outbound(caller);

        if (invitation === undefined) return yield* Effect.die("Missing invitation");
        const accepted = { reply: invitation.id, message: "wamid.accept", occurredMs: now + 2000 };
        yield* native(() =>
          maintenance.exec(
            "CREATE TRIGGER refuse_lifetime BEFORE INSERT ON lifetime_registry BEGIN SELECT RAISE(ABORT,'offline'); END"
          )
        );
        expect(yield* send(acepto, accepted)).toBe(503);
        yield* native(() => maintenance.exec("DROP TRIGGER refuse_lifetime"));
        expect(yield* routes).toEqual([{ n: 1 }]);

        yield* native(() =>
          directory.exec(
            "UPDATE whatsapp_consent_exchanges SET disclosure_json=json_set(disclosure_json,'$.revision','whatsapp-signup-2026-01-01')"
          )
        );
        expect(yield* send(acepto, accepted)).toBe(200);
        expect(yield* routes).toEqual([{ n: 0 }]);
        expect((yield* outbound(caller)).map(invitationOf)).toEqual([
          { body: whatsappSignupDisclosure().text, buttons: ["Acepto"] },
          { body: whatsappSignupDisclosure().text, buttons: ["Acepto"] },
        ]);
      })
  );
  test.effect(
    "removes the accepted exchange and its replies when the WhatsApp-created User is erased",
    () =>
      Effect.gen(function* () {
        const subject = yield* setup;
        const { runtime, directory, send, outbound } = subject;
        const now = yield* Clock.currentTimeMillis;

        expect(yield* send(text("Hola"))).toBe(200);
        const [invitation] = yield* outbound(caller);

        if (invitation === undefined) return yield* Effect.die("Missing invitation");
        expect(yield* send(acepto, { reply: invitation.id, occurredMs: now + 2000 })).toBe(200);
        const { userId } = yield* registered(subject);
        const reference = "20000000-0000-4000-8000-000000000208";

        const erasure = yield* native(() =>
          runtime.unsafeGetDurableObjectStorage("core", "Erasure", { name: erasureRegistryName })
        );

        yield* native(() =>
          erasure.exec(
            "INSERT INTO erasure_cases(user_id,reference,requested_at_ms,state,next_check_ms) VALUES(?,?,1,'ExternalPending',4102444800000)",
            userId,
            reference
          )
        );
        yield* native(() =>
          directory.exec(
            "INSERT INTO erasure_barriers(user_id,reference,requested_at_ms) VALUES(?,?,1)",
            userId,
            reference
          )
        );

        const owner = (yield* native(() =>
          runtime.getDurableObjectNamespace("DIRECTORY", "core")
        )).getByName("directory-v1");

        const cleaned = yield* native(() =>
          owner.fetch(participantCleanupUrl, {
            method: "POST",
            body: JSON.stringify({ userId, reference, requestedAtMs: 1, action: "clean" }),
          })
        );

        expect(cleaned.status).toBe(200);
        expect(
          yield* native(() =>
            directory.exec(
              "SELECT (SELECT count(*) FROM whatsapp_consent_exchanges) AS exchanges,(SELECT count(*) FROM whatsapp_consent_sends) AS replies"
            )
          )
        ).toEqual([{ exchanges: 0, replies: 0 }]);
      })
  );
  test.effect("removes an expired exchange and its replies from the Directory", () =>
    Effect.gen(function* () {
      const { directory, send } = yield* setup;

      expect(yield* send(text("Hola"))).toBe(200);
      yield* native(() => directory.exec("UPDATE whatsapp_consent_exchanges SET expires_at_ms=1"));
      yield* native(() => directory.exec("UPDATE whatsapp_consent_sends SET expires_at_ms=1"));
      expect(yield* send(text("Hola"), { caller: "CO.Later" })).toBe(200);

      expect(
        yield* native(() =>
          directory.exec(
            "SELECT (SELECT count(*) FROM whatsapp_consent_exchanges WHERE bsuid=?1) AS exchanges,(SELECT count(*) FROM whatsapp_consent_sends WHERE bsuid=?1) AS replies",
            caller
          )
        )
      ).toEqual([{ exchanges: 0, replies: 0 }]);
    })
  );
});
