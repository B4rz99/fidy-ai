import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Clock, Effect, Schedule, Schema } from "effect";
import type { DurableObjectStorageHandle, Miniflare } from "miniflare";
import { expect } from "vitest";
import { browserSessionBindingHeader } from "../../src/shell/browser-transport/contract";
import { whatsappSignupDisclosure } from "../../src/shell/consent/operations";
import { whatsappConnectionPaths } from "../../src/shell/onboarding/contract";
import { browser } from "../browser-bootstrap.test-fixture";
import { type InboundContent, inboundWith } from "../signed-whatsapp.test-fixture";
import { native, nativeBrowserPlatform } from "../user-store.test-fixture";

const caller = "CO.WebPerson";

const outboundId = "wamid.signup";

const acepto: InboundContent = {
  type: "interactive",
  interactive: {
    type: "button_reply",
    button_reply: { id: "fidy-consent-accept", title: "Acepto" },
  },
};

const text = (body: string): InboundContent => ({ type: "text", text: { body } });

const Sent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("text"), text: Schema.Struct({ body: Schema.String }) }),
  Schema.Struct({
    type: Schema.Literal("interactive"),
    interactive: Schema.Struct({ body: Schema.Struct({ text: Schema.String }) }),
  }),
]);

const Issued = Schema.Struct({ code: Schema.String, expiresAt: Schema.Int });

const Binding = Schema.Struct({ binding: Schema.String });

type WebSession = Readonly<{ cookie: string; binding: string }>;

const signUpOnWeb = Effect.fn(function* (runtime: Miniflare, subject: string) {
  const web = browser(runtime);
  const { proof } = yield* web.verified(subject);
  const completed = yield* web.post("/web/providers/google/complete", proof);
  expect(completed.status).toBe(200);
  yield* native(() => completed.arrayBuffer());
  const redeemed = yield* web.post("/web/pairings/redeem", proof);
  const cookie = redeemed.headers.get("set-cookie")?.split(";")[0];

  if (cookie === undefined) return yield* Effect.die("Missing session cookie");
  yield* native(() => redeemed.arrayBuffer());

  const bound = yield* native(() =>
    runtime.dispatchFetch(web.api + "/web/session/binding", {
      headers: { ...web.headers, cookie },
    })
  );

  const { binding } = yield* Schema.decodeUnknownEffect(Binding)(yield* native(() => bound.json()));

  return { cookie, binding } satisfies WebSession;
});

const setup = Effect.gen(function* () {
  const runtime = yield* (yield* nativeBrowserPlatform)();
  const web = browser(runtime);

  const directory = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "Directory", { name: "directory-v1" })
  );

  const { FIXTURE_PROVIDER: provider } = yield* native(() =>
    runtime.getBindings<{ FIXTURE_PROVIDER: Fetcher }>("core")
  );

  const call = Effect.fn(function* (session: WebSession, path: string, body: unknown) {
    const response = yield* native(() =>
      runtime.dispatchFetch(web.api + path, {
        method: "POST",
        headers: {
          ...web.headers,
          cookie: session.cookie,
          [browserSessionBindingHeader]: session.binding,
        },
        body: JSON.stringify(body),
      })
    );

    return { status: response.status, body: yield* native(() => response.json()) };
  });

  const issue = Effect.fn(function* (session: WebSession) {
    const issued = yield* call(session, whatsappConnectionPaths.issue, {});
    expect(issued.status).toBe(200);

    return yield* Schema.decodeUnknownEffect(Issued)(issued.body);
  });

  const standing = (session: WebSession): ReturnType<typeof call> =>
    call(session, whatsappConnectionPaths.standing, {});

  const decide = (session: WebSession, decision: "confirm" | "reject"): ReturnType<typeof call> =>
    call(session, whatsappConnectionPaths.decision, { decision });

  const send = Effect.fn(function* (
    content: InboundContent,
    options: Partial<Readonly<{ caller: string; reply: string; occurredMs: number }>> = {}
  ) {
    const response = yield* inboundWith(runtime, { caller, ...options, content });
    yield* native(() => response.arrayBuffer());

    return response.status;
  });

  const sent = Effect.gen(function* () {
    const bodies = yield* Schema.decodeUnknownEffect(Schema.Array(Schema.String))(
      yield* native(() =>
        provider.fetch("https://kapso.fixture.invalid/sent").then((reply) => reply.json())
      )
    );

    const messages = yield* Effect.forEach(bodies, (body) =>
      Schema.decodeEffect(Schema.fromJsonString(Sent))(body)
    );

    return messages.map((message) =>
      message.type === "text" ? message.text.body : message.interactive.body.text
    );
  });

  const sentAfter = (count: number): typeof sent =>
    sent.pipe(
      Effect.filterOrFail(
        (messages) => messages.length >= count,
        () => "pending" as const
      ),
      Effect.retry({ times: 200, schedule: Schedule.spaced("50 millis") }),
      Effect.orDie
    );

  const ownerOf = Effect.gen(function* () {
    const [row] = yield* Schema.decodeUnknownEffect(
      Schema.Array(Schema.Struct({ user_id: Schema.String }))
    )(yield* native(() => directory.exec("SELECT user_id FROM provider_routes")));

    if (row === undefined) return yield* Effect.die("Missing web User");

    return yield* native(() =>
      runtime.unsafeGetDurableObjectStorage("core", "UserStore", { name: row.user_id })
    );
  });

  return { runtime, directory, call, issue, standing, decide, send, sent, sentAfter, ownerOf };
});

const codeRefused =
  "Ese código no sirve: ya se usó o venció. Crea uno nuevo en la web de Fidy con «Conectar WhatsApp».";

const confirmOnWeb =
  "Listo. Vuelve a la web de Fidy y confirma que este es tu WhatsApp para terminar de conectarlo.";

const offerConnection = Effect.fn(function* (subject: Effect.Success<typeof setup>) {
  const session = yield* signUpOnWeb(subject.runtime, "web-person");
  const { code } = yield* subject.issue(session);
  const now = yield* Clock.currentTimeMillis;

  expect(yield* subject.send(text("Conectar WhatsApp " + code))).toBe(200);
  expect(yield* subject.send(acepto, { reply: outboundId, occurredMs: now + 2000 })).toBe(200);
  expect(yield* subject.sentAfter(2)).toEqual([whatsappSignupDisclosure().text, confirmOnWeb]);

  return { session, code, store: yield* subject.ownerOf };
});

const identityOf = (store: DurableObjectStorageHandle): Effect.Effect<unknown> =>
  native(() =>
    store.exec(
      "SELECT (SELECT whatsapp_bsuid FROM users) AS bsuid,(SELECT count(*) FROM consent_history WHERE record_type='whatsapp_grant') AS consents"
    )
  );

type Refusal = Readonly<{
  prepare: (
    input: Readonly<{ subject: Effect.Success<typeof setup>; session: WebSession; code: string }>
  ) => Effect.Effect<number>;
  message: (code: string) => string;
  connected: number;
}>;

const command = (code: string): string => "Conectar WhatsApp " + code;

const refusals: ReadonlyArray<readonly [string, Refusal]> = [
  [
    "an unknown code",
    {
      prepare: () => Effect.succeed(0),
      message: () => command("ABCDEFGHIJKLMNOPQRSTUVWXYZ"),
      connected: 0,
    },
  ],
  [
    "an expired code",
    {
      prepare: ({ subject }) =>
        native(() =>
          subject.directory.exec("UPDATE whatsapp_connect_codes SET expires_at_ms=1")
        ).pipe(Effect.as(0)),
      message: command,
      connected: 0,
    },
  ],
  [
    "a code another caller already sent",
    {
      prepare: ({ subject, code }) =>
        subject.send(text(command(code)), { caller: "CO.First" }).pipe(Effect.as(1), Effect.orDie),
      message: command,
      connected: 0,
    },
  ],
  [
    "a code already used",
    {
      prepare: ({ subject, session, code }) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          yield* subject.send(text(command(code)), { caller: "CO.First" });
          yield* subject.send(acepto, {
            caller: "CO.First",
            reply: outboundId,
            occurredMs: now + 2000,
          });
          expect((yield* subject.decide(session, "confirm")).status).toBe(200);

          return 2;
        }).pipe(Effect.orDie),
      message: command,
      connected: 1,
    },
  ],
];

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  test.effect(
    "connects the WhatsApp that sends the code to the web-created User only after the web app confirms its masked number",
    () =>
      Effect.gen(function* () {
        const subject = yield* setup;
        const session = yield* signUpOnWeb(subject.runtime, "web-person");
        const { code } = yield* subject.issue(session);
        const now = yield* Clock.currentTimeMillis;

        expect((yield* subject.standing(session)).body).toMatchObject({ status: "waiting" });
        expect(yield* subject.send(text("Conectar WhatsApp " + code))).toBe(200);
        expect(yield* subject.sentAfter(1)).toEqual([whatsappSignupDisclosure().text]);
        expect(yield* subject.send(acepto, { reply: outboundId, occurredMs: now + 2000 })).toBe(
          200
        );
        expect((yield* subject.standing(session)).body).toEqual({
          status: "confirming",
          phoneSuffix: "4567",
        });

        const store = yield* subject.ownerOf;

        expect(
          yield* native(() => store.exec("SELECT whatsapp_bsuid AS bsuid FROM users"))
        ).toEqual([{ bsuid: null }]);
        expect(yield* subject.decide(session, "confirm")).toEqual({
          status: 200,
          body: { status: "connected" },
        });
        expect((yield* subject.standing(session)).body).toEqual({ status: "connected" });
        expect(yield* subject.call(session, whatsappConnectionPaths.issue, {})).toEqual({
          status: 409,
          body: { status: "connected" },
        });
        expect(
          yield* native(() =>
            store.exec(
              "SELECT (SELECT count(*) FROM users) AS users,(SELECT whatsapp_bsuid FROM users) AS bsuid,(SELECT trial_ends_at_ms-trial_started_at_ms FROM users) AS trial,(SELECT group_concat(record_type) FROM (SELECT record_type FROM consent_history ORDER BY record_type)) AS consents"
            )
          )
        ).toEqual([
          {
            users: 1,
            bsuid: caller,
            trial: 604_800_000,
            consents: "processing_grant,whatsapp_grant",
          },
        ]);
        expect(
          yield* native(() =>
            subject.directory.exec(
              "SELECT count(*) AS n FROM whatsapp_routes WHERE bsuid=? AND established=1",
              caller
            )
          )
        ).toEqual([{ n: 1 }]);

        expect(yield* subject.sentAfter(2)).toEqual([
          whatsappSignupDisclosure().text,
          "Listo. Vuelve a la web de Fidy y confirma que este es tu WhatsApp para terminar de conectarlo.",
        ]);
        expect(yield* native(() => store.exec("SELECT kind FROM whatsapp_notices"))).toEqual([
          { kind: "WhatsAppConnected" },
        ]);
      })
  );
  test.effect(
    "attaches nothing when the web app answers No soy yo, and the caller starts over as a stranger",
    () =>
      Effect.gen(function* () {
        const subject = yield* setup;
        const { session, store } = yield* offerConnection(subject);

        expect(yield* subject.decide(session, "reject")).toEqual({
          status: 200,
          body: { status: "cancelled" },
        });
        expect((yield* subject.standing(session)).body).toEqual({ status: "expired" });
        expect(yield* identityOf(store)).toEqual([{ bsuid: null, consents: 0 }]);
        expect(yield* subject.send(text("Hola"))).toBe(200);
        expect((yield* subject.sentAfter(3))[2]).toBe(whatsappSignupDisclosure().text);
        expect(
          yield* native(() => subject.directory.exec("SELECT count(*) AS n FROM whatsapp_routes"))
        ).toEqual([{ n: 0 }]);
      })
  );
  test.effect("refuses a confirmation that arrives after the code expired", () =>
    Effect.gen(function* () {
      const subject = yield* setup;
      const { session, store } = yield* offerConnection(subject);

      yield* native(() => store.exec("UPDATE whatsapp_connections SET expires_at_ms=1"));
      yield* native(() =>
        subject.directory.exec("UPDATE whatsapp_consent_exchanges SET expires_at_ms=1")
      );

      expect(yield* subject.decide(session, "confirm")).toEqual({
        status: 409,
        body: { status: "expired" },
      });
      expect(yield* identityOf(store)).toEqual([{ bsuid: null, consents: 0 }]);
      expect(
        yield* native(() => subject.directory.exec("SELECT count(*) AS n FROM whatsapp_routes"))
      ).toEqual([{ n: 0 }]);
    })
  );
  test.effect.each(refusals)("answers %s with a refusal and connects nobody", ([, scenario]) =>
    Effect.gen(function* () {
      const subject = yield* setup;
      const session = yield* signUpOnWeb(subject.runtime, "web-person");
      const { code } = yield* subject.issue(session);
      const store = yield* subject.ownerOf;
      const prior = yield* scenario.prepare({ subject, session, code });

      expect(yield* subject.send(text(scenario.message(code)))).toBe(200);
      expect((yield* subject.sentAfter(prior + 1))[prior]).toBe(codeRefused);
      expect(
        yield* native(() =>
          store.exec("SELECT count(*) AS n FROM users WHERE whatsapp_bsuid IS NOT NULL")
        )
      ).toEqual([{ n: scenario.connected }]);
      expect(
        yield* native(() =>
          subject.directory.exec("SELECT count(*) AS n FROM whatsapp_routes WHERE bsuid=?", caller)
        )
      ).toEqual([{ n: 0 }]);
    })
  );
  test.effect(
    "refuses a code from a caller already routed to a User and never merges the two Users",
    () =>
      Effect.gen(function* () {
        const subject = yield* setup;
        const now = yield* Clock.currentTimeMillis;
        const member = "CO.Member";

        expect(yield* subject.send(text("Hola"), { caller: member })).toBe(200);
        expect(
          yield* subject.send(acepto, { caller: member, reply: outboundId, occurredMs: now + 2000 })
        ).toBe(200);

        const session = yield* signUpOnWeb(subject.runtime, "web-person");
        const { code } = yield* subject.issue(session);
        const store = yield* subject.ownerOf;

        expect(yield* subject.send(text(command(code)), { caller: member })).toBe(200);
        expect(yield* subject.sent).toContain(
          "Este WhatsApp ya está conectado a una cuenta de Fidy, así que no lo conecté a otra."
        );
        expect((yield* subject.standing(session)).body).toMatchObject({ status: "waiting" });
        expect(yield* identityOf(store)).toEqual([{ bsuid: null, consents: 0 }]);
        expect(
          yield* native(() =>
            subject.directory.exec(
              "SELECT count(DISTINCT user_id) AS users FROM whatsapp_routes WHERE bsuid=?",
              member
            )
          )
        ).toEqual([{ users: 1 }]);
      })
  );
  test.effect("asks for a fresh sign-in before issuing a code", () =>
    Effect.gen(function* () {
      const subject = yield* setup;
      const session = yield* signUpOnWeb(subject.runtime, "web-person");
      const store = yield* subject.ownerOf;

      yield* native(() =>
        store.exec(
          "UPDATE web_sessions SET created_at_ms=created_at_ms-1200000,fresh_until_ms=fresh_until_ms-1200000,hard_expires_at_ms=hard_expires_at_ms-1200000"
        )
      );

      expect(yield* subject.call(session, whatsappConnectionPaths.issue, {})).toEqual({
        status: 403,
        body: { status: "stale" },
      });
    })
  );
});
