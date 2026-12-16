import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Clock, Effect, Schedule, Schema } from "effect";
import type { DurableObjectStorageHandle, Miniflare } from "miniflare";
import { expect } from "vitest";
import { browserSessionBindingHeader } from "~/browser-transport/declarations";
import { whatsappConnectDisclosure, whatsappSignupDisclosure } from "~/consent/operations";
import { erasureRegistryName } from "~/erasure/erasure-contract";
import { participantCleanupUrl } from "~/erasure-store/erasure-store-contract";
import { whatsappConnectionPaths } from "./declarations";
import { browser } from "~/test-support/browser-bootstrap.test-fixture";
import { type InboundContent, inboundWith } from "~/test-support/signed-whatsapp.test-fixture";
import {
  native,
  nativeBrowserAlarmPlatform,
  nativeBrowserPlatform,
} from "~/test-support/user-store.test-fixture";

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

const setupWith = Effect.fn("setupWith")(function* (platform: typeof nativeBrowserPlatform) {
  const runtime = yield* (yield* platform)();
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

  const decide = (
    session: WebSession,
    decision: "confirm" | "reject" | "withdraw"
  ): ReturnType<typeof call> => call(session, whatsappConnectionPaths.decision, { decision });

  const send = Effect.fn(function* (
    content: InboundContent,
    options: Partial<
      Readonly<{
        caller: string;
        reply: string;
        occurredMs: number;
        withheldPhone: boolean;
        endpoint: string;
      }>
    > = {}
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

const setup = setupWith(nativeBrowserPlatform);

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
  expect(yield* subject.sentAfter(2)).toEqual([whatsappConnectDisclosure().text, confirmOnWeb]);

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

const connectionExpired =
  "Tu código para conectar WhatsApp venció, así que no lo conecté. Crea uno nuevo en la web de Fidy con «Conectar WhatsApp».";

const phoneMissing =
  "No pude conectar este WhatsApp porque WhatsApp no me compartió su número, y lo necesito para que confirmes en la web de Fidy que es el tuyo.";

const routesOf = (directory: DurableObjectStorageHandle): Effect.Effect<unknown> =>
  native(() => directory.exec("SELECT count(*) AS n FROM whatsapp_routes"));

const establishedRoutes = (directory: DurableObjectStorageHandle): Effect.Effect<unknown> =>
  native(() => directory.exec("SELECT count(*) AS n FROM whatsapp_routes WHERE established=1"));

const staleConnections: ReadonlyArray<
  readonly [string, (directory: DurableObjectStorageHandle) => Effect.Effect<unknown>]
> = [
  [
    "its code expired",
    (directory): Effect.Effect<unknown> =>
      native(() => directory.exec("UPDATE whatsapp_consent_exchanges SET connect_expires_at_ms=1")),
  ],
  [
    "its disclosure revision changed",
    (directory): Effect.Effect<unknown> =>
      native(() =>
        directory.exec(
          "UPDATE whatsapp_consent_exchanges SET disclosure_json=json_set(disclosure_json,'$.revision','whatsapp-connect-2026-01-01')"
        )
      ),
  ],
];

const dumpText = (store: DurableObjectStorageHandle): Effect.Effect<string> =>
  Effect.gen(function* () {
    const tables = yield* Schema.decodeUnknownEffect(
      Schema.Array(Schema.Struct({ name: Schema.String }))
    )(
      yield* native(() =>
        store.exec(
          "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'"
        )
      )
    );

    const rows = yield* Effect.forEach(tables, ({ name }) =>
      native(() => store.exec(`SELECT * FROM "${name}"`))
    );

    return yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(rows);
  }).pipe(Effect.orDie);

const erase = Effect.fn(function* (
  subject: Effect.Success<typeof setup>,
  store: DurableObjectStorageHandle
) {
  const [owner] = yield* Schema.decodeUnknownEffect(
    Schema.Array(Schema.Struct({ id: Schema.String }))
  )(yield* native(() => store.exec("SELECT id FROM users")));

  if (owner === undefined) return yield* Effect.die("Missing web User");
  const reference = "20000000-0000-4000-8000-000000000301";

  const registry = yield* native(() =>
    subject.runtime.unsafeGetDurableObjectStorage("core", "Erasure", { name: erasureRegistryName })
  );

  yield* native(() =>
    registry.exec(
      "INSERT INTO erasure_cases(user_id,reference,requested_at_ms,state,next_check_ms) VALUES(?,?,1,'ExternalPending',4102444800000)",
      owner.id,
      reference
    )
  );
  yield* native(() =>
    subject.directory.exec(
      "INSERT INTO erasure_barriers(user_id,reference,requested_at_ms) VALUES(?,?,1)",
      owner.id,
      reference
    )
  );

  const directory = (yield* native(() =>
    subject.runtime.getDurableObjectNamespace("DIRECTORY", "core")
  )).getByName("directory-v1");

  return yield* native(() =>
    directory.fetch(participantCleanupUrl, {
      method: "POST",
      body: JSON.stringify({ userId: owner.id, reference, requestedAtMs: 1, action: "clean" }),
    })
  );
});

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
        expect(yield* subject.sentAfter(1)).toEqual([whatsappConnectDisclosure().text]);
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
          whatsappConnectDisclosure().text,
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
        expect((yield* subject.standing(session)).body).toEqual({ status: "already_connected" });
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
  test.effect.each(staleConnections)(
    "answers «Acepto» on a connection invitation whose %s with an expiry reply and never creates a second User",
    ([, staleify]) =>
      Effect.gen(function* () {
        const subject = yield* setup;
        const session = yield* signUpOnWeb(subject.runtime, "web-person");
        const { code } = yield* subject.issue(session);
        const now = yield* Clock.currentTimeMillis;
        const store = yield* subject.ownerOf;

        expect(yield* subject.send(text(command(code)))).toBe(200);
        yield* staleify(subject.directory);
        expect(yield* subject.send(acepto, { reply: outboundId, occurredMs: now + 2000 })).toBe(
          200
        );
        expect(yield* subject.send(acepto, { reply: outboundId, occurredMs: now + 3000 })).toBe(
          200
        );
        expect(yield* subject.sentAfter(3)).toEqual([
          whatsappConnectDisclosure().text,
          connectionExpired,
          connectionExpired,
        ]);
        expect(yield* routesOf(subject.directory)).toEqual([{ n: 0 }]);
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
    "answers «Acepto» after the web confirmation window closed with an expiry reply instead of a signup invitation",
    () =>
      Effect.gen(function* () {
        const subject = yield* setup;
        yield* offerConnection(subject);
        const now = yield* Clock.currentTimeMillis;

        yield* native(() =>
          subject.directory.exec("UPDATE whatsapp_consent_exchanges SET connect_expires_at_ms=1")
        );
        expect(yield* subject.send(acepto, { reply: outboundId, occurredMs: now + 3000 })).toBe(
          200
        );
        expect((yield* subject.sentAfter(3))[2]).toBe(connectionExpired);
        expect(yield* routesOf(subject.directory)).toEqual([{ n: 0 }]);
      })
  );
  test.effect.each([
    ["text", text("Hola")],
    [
      "a photo",
      {
        type: "image",
        image: { id: "media.photo", caption: "almuerzo 25 mil" },
      },
    ],
  ] satisfies ReadonlyArray<readonly [string, InboundContent]>)(
    "answers %s after an expired connection attempt with the expiry reply and creates no second User",
    ([, content]) =>
      Effect.gen(function* () {
        const subject = yield* setup;
        const session = yield* signUpOnWeb(subject.runtime, "web-person");
        const { code } = yield* subject.issue(session);
        const store = yield* subject.ownerOf;

        expect(yield* subject.send(text(command(code)))).toBe(200);
        yield* native(() =>
          subject.directory.exec("UPDATE whatsapp_consent_exchanges SET connect_expires_at_ms=1")
        );

        expect(yield* subject.send(content)).toBe(200);
        expect(yield* subject.sentAfter(2)).toEqual([
          whatsappConnectDisclosure().text,
          connectionExpired,
        ]);
        expect(
          yield* native(() =>
            store.exec(
              "SELECT (SELECT count(*) FROM users) AS users,(SELECT trial_ends_at_ms-trial_started_at_ms FROM users) AS trial,(SELECT count(*) FROM consent_history) AS consents"
            )
          )
        ).toEqual([{ users: 1, trial: 604_800_000, consents: 1 }]);
        expect(yield* routesOf(subject.directory)).toEqual([{ n: 0 }]);
      })
  );
  test.effect(
    "answers a message after the web confirmation window closed with the expiry reply, never a signup invitation",
    () =>
      Effect.gen(function* () {
        const subject = yield* setup;
        const { store } = yield* offerConnection(subject);

        yield* native(() =>
          subject.directory.exec("UPDATE whatsapp_consent_exchanges SET connect_expires_at_ms=1")
        );

        expect(yield* subject.send(text("Hola"))).toBe(200);
        expect((yield* subject.sentAfter(3))[2]).toBe(connectionExpired);
        expect(
          yield* native(() =>
            store.exec(
              "SELECT (SELECT count(*) FROM users) AS users,(SELECT count(*) FROM consent_history) AS consents"
            )
          )
        ).toEqual([{ users: 1, consents: 1 }]);
        expect(yield* routesOf(subject.directory)).toEqual([{ n: 0 }]);
      })
  );
  test.effect(
    "records the connection disclosure revision and its digest as the WhatsApp ConsentRecord",
    () =>
      Effect.gen(function* () {
        const subject = yield* setup;
        const { session, store } = yield* offerConnection(subject);

        expect((yield* subject.decide(session, "confirm")).status).toBe(200);
        expect(
          yield* native(() =>
            store.exec(
              "SELECT json_extract(disclosure_json,'$.revision') AS revision,json_extract(disclosure_json,'$.contentSha256') AS digest FROM consent_history WHERE record_type='whatsapp_grant'"
            )
          )
        ).toEqual([
          {
            revision: whatsappConnectDisclosure().revision,
            digest: whatsappConnectDisclosure().contentSha256,
          },
        ]);
      })
  );
  test.effect(
    "answers a typed decline of the connection invitation and shows the decline on the web",
    () =>
      Effect.gen(function* () {
        const subject = yield* setup;
        const session = yield* signUpOnWeb(subject.runtime, "web-person");
        const { code } = yield* subject.issue(session);
        const store = yield* subject.ownerOf;

        expect(yield* subject.send(text(command(code)))).toBe(200);
        expect(yield* subject.send(text("No"))).toBe(200);
        expect((yield* subject.sentAfter(2))[1]).toBe("Entendido, no conecté este WhatsApp.");
        expect((yield* subject.standing(session)).body).toEqual({ status: "declined" });
        expect(yield* identityOf(store)).toEqual([{ bsuid: null, consents: 0 }]);
      })
  );
  test.effect(
    "refuses to connect a caller whose phone number WhatsApp withholds, so the web never confirms an unmasked number",
    () =>
      Effect.gen(function* () {
        const subject = yield* setup;
        const session = yield* signUpOnWeb(subject.runtime, "web-person");
        const { code } = yield* subject.issue(session);
        const store = yield* subject.ownerOf;
        const now = yield* Clock.currentTimeMillis;

        const withheld = { withheldPhone: true, endpoint: "998877665544332" };

        expect(yield* subject.send(text(command(code)), withheld)).toBe(200);
        expect(yield* subject.sentAfter(1)).toEqual([phoneMissing]);
        expect((yield* subject.standing(session)).body).toEqual({ status: "phone_missing" });

        const second = yield* subject.issue(session);

        expect(
          yield* subject.send(text(command(second.code)), { endpoint: withheld.endpoint })
        ).toBe(200);
        expect(
          yield* subject.send(acepto, { ...withheld, reply: outboundId, occurredMs: now + 2000 })
        ).toBe(200);
        expect((yield* subject.sentAfter(3))[2]).toBe(phoneMissing);
        expect((yield* subject.standing(session)).body).toEqual({ status: "phone_missing" });
        expect((yield* subject.decide(session, "confirm")).status).toBe(409);
        expect(yield* identityOf(store)).toEqual([{ bsuid: null, consents: 0 }]);
        expect(yield* routesOf(subject.directory)).toEqual([{ n: 0 }]);
      })
  );
  test.effect(
    "keeps one consistent outcome when the web confirms and rejects the same connection at once",
    () =>
      Effect.gen(function* () {
        const subject = yield* setup;
        const { session, store } = yield* offerConnection(subject);

        const [confirmed, rejected] = yield* Effect.all(
          [subject.decide(session, "confirm"), subject.decide(session, "reject")],
          { concurrency: 2 }
        );

        const identity = yield* identityOf(store);
        const established = yield* establishedRoutes(subject.directory);
        const routes = yield* routesOf(subject.directory);

        expect(
          [confirmed.status, rejected.status].toSorted((first, second) => first - second)
        ).toEqual([200, 409]);
        expect([{ identity, established, routes }]).toContainEqual(
          confirmed.status === 200
            ? {
                identity: [{ bsuid: caller, consents: 1 }],
                established: [{ n: 1 }],
                routes: [{ n: 1 }],
              }
            : {
                identity: [{ bsuid: null, consents: 0 }],
                established: [{ n: 0 }],
                routes: [{ n: 0 }],
              }
        );
      })
  );
  test.effect("lets only one of two callers who send the same code at once claim it", () =>
    Effect.gen(function* () {
      const subject = yield* setup;
      const session = yield* signUpOnWeb(subject.runtime, "web-person");
      const { code } = yield* subject.issue(session);

      yield* Effect.all(
        [
          subject.send(text(command(code)), { caller: "CO.First" }),
          subject.send(text(command(code)), { caller: "CO.Second" }),
        ],
        { concurrency: 2 }
      );

      const replies = yield* subject.sentAfter(2);

      expect(replies).toHaveLength(2);
      expect(replies).toEqual(
        expect.arrayContaining([codeRefused, whatsappConnectDisclosure().text])
      );
      expect(
        yield* native(() =>
          subject.directory.exec("SELECT count(*) AS n FROM whatsapp_consent_exchanges")
        )
      ).toEqual([{ n: 1 }]);
    })
  );
  test.effect("keeps the reserved route while an erasure barrier fences the User", () =>
    Effect.gen(function* () {
      const subject = yield* setup;
      const { session, store } = yield* offerConnection(subject);

      const [owner] = yield* Schema.decodeUnknownEffect(
        Schema.Array(Schema.Struct({ id: Schema.String }))
      )(yield* native(() => store.exec("SELECT id FROM users")));

      if (owner === undefined) return yield* Effect.die("Missing web User");
      yield* native(() =>
        subject.directory.exec(
          "INSERT INTO whatsapp_routes(portfolio,bsuid,user_id,attempt_id) SELECT portfolio,bsuid,?,id FROM whatsapp_consent_exchanges WHERE connect_user=?",
          owner.id,
          owner.id
        )
      );
      yield* native(() =>
        subject.directory.exec(
          "INSERT INTO erasure_barriers(user_id,reference,requested_at_ms) VALUES(?,?,1)",
          owner.id,
          "20000000-0000-4000-8000-000000000901"
        )
      );

      expect((yield* subject.decide(session, "reject")).status).toBe(200);
      expect(yield* routesOf(subject.directory)).toEqual([{ n: 1 }]);
    })
  );
  test.effect(
    "refuses the standing and the decision to any session other than the one that issued the code",
    () =>
      Effect.gen(function* () {
        const subject = yield* setup;
        const { session, store } = yield* offerConnection(subject);
        const sameUser = yield* signUpOnWeb(subject.runtime, "web-person");
        const otherUser = yield* signUpOnWeb(subject.runtime, "other-person");

        expect((yield* subject.standing(sameUser)).body).toEqual({ status: "expired" });
        expect(yield* subject.decide(sameUser, "confirm")).toEqual({
          status: 409,
          body: { status: "expired" },
        });
        expect((yield* subject.standing(otherUser)).body).toEqual({ status: "expired" });
        expect((yield* subject.decide(otherUser, "confirm")).status).toBe(409);
        expect(yield* identityOf(store)).toEqual([{ bsuid: null, consents: 0 }]);
        expect((yield* subject.standing(session)).body).toEqual({
          status: "confirming",
          phoneSuffix: "4567",
        });
      })
  );
  test.effect("refuses an earlier code once the User issues a new one", () =>
    Effect.gen(function* () {
      const subject = yield* setup;
      const session = yield* signUpOnWeb(subject.runtime, "web-person");
      const earlier = yield* subject.issue(session);
      yield* subject.issue(session);

      expect(yield* subject.send(text(command(earlier.code)))).toBe(200);
      expect(yield* subject.sentAfter(1)).toEqual([codeRefused]);
    })
  );
  test.effect("stores only the digest of the code in the Directory and the User", () =>
    Effect.gen(function* () {
      const subject = yield* setup;
      const { code, store } = yield* offerConnection(subject);

      expect(yield* dumpText(subject.directory)).not.toContain(code);
      expect(yield* dumpText(store)).not.toContain(code);
    })
  );
  test.effect(
    "attaches nothing when the User is being erased before the web confirms the connection",
    () =>
      Effect.gen(function* () {
        const subject = yield* setup;
        const { session, store } = yield* offerConnection(subject);

        yield* native(() =>
          store.exec(
            "INSERT INTO erasure_requests(id,user_id,state) SELECT 'connection-erasure',id,'Draining' FROM users"
          )
        );

        expect((yield* subject.decide(session, "confirm")).status).not.toBe(200);
        expect(yield* identityOf(store)).toEqual([{ bsuid: null, consents: 0 }]);
        expect(yield* establishedRoutes(subject.directory)).toEqual([{ n: 0 }]);
      })
  );
  test.effect(
    "removes the User's connect code and connection exchanges when the User is erased",
    () =>
      Effect.gen(function* () {
        const subject = yield* setup;
        const session = yield* signUpOnWeb(subject.runtime, "web-person");
        const { code } = yield* subject.issue(session);
        const store = yield* subject.ownerOf;

        expect(yield* subject.send(text(command(code)))).toBe(200);
        expect((yield* erase(subject, store)).status).toBe(200);
        expect(
          yield* native(() =>
            subject.directory.exec(
              "SELECT (SELECT count(*) FROM whatsapp_connect_codes) AS codes,(SELECT count(*) FROM whatsapp_consent_exchanges) AS exchanges"
            )
          )
        ).toEqual([{ codes: 0, exchanges: 0 }]);
      })
  );
  test.effect("withdraws a waiting code so a caller who sends it later is refused", () =>
    Effect.gen(function* () {
      const subject = yield* setup;
      const session = yield* signUpOnWeb(subject.runtime, "web-person");
      const { code } = yield* subject.issue(session);

      expect(yield* subject.decide(session, "withdraw")).toEqual({
        status: 200,
        body: { status: "withdrawn" },
      });
      expect((yield* subject.standing(session)).body).toEqual({ status: "expired" });
      expect(yield* subject.send(text(command(code)))).toBe(200);
      expect(yield* subject.sentAfter(1)).toEqual([codeRefused]);
    })
  );

  test.effect("schedules abandoned connection cleanup at the row's own deadline", () =>
    Effect.gen(function* () {
      const subject = yield* setupWith(nativeBrowserAlarmPlatform);
      const session = yield* signUpOnWeb(subject.runtime, "web-person");
      const { expiresAt } = yield* subject.issue(session);
      const store = yield* subject.ownerOf;

      const [owner] = yield* Schema.decodeUnknownEffect(
        Schema.Array(Schema.Struct({ id: Schema.String }))
      )(yield* native(() => store.exec("SELECT id FROM users")));

      if (owner === undefined) return yield* Effect.die("Missing web User");

      const userStore = (yield* native(() =>
        subject.runtime.getDurableObjectNamespace("USER_STORE", "core")
      )).getByName(owner.id);

      const Alarm = Schema.Struct({ alarm: Schema.NullOr(Schema.Int) });

      const alarm = (): Promise<typeof Alarm.Type> =>
        userStore
          .fetch("https://fixture.invalid/alarm")
          .then((response) => response.json())
          .then(Schema.decodeUnknownSync(Alarm));

      expect(yield* native(alarm)).toEqual({ alarm: expiresAt + 3_600_000 });

      yield* native(() =>
        userStore.fetch("https://fixture.invalid/clocked-alarm?now=" + (expiresAt + 3_600_001))
      );
      expect(
        yield* native(() => store.exec("SELECT count(*) AS n FROM whatsapp_connections"))
      ).toEqual([{ n: 0 }]);
    })
  );
  test.effect("repairs a cancelled connection settlement before issuing a new code", () =>
    Effect.gen(function* () {
      const subject = yield* setupWith(nativeBrowserAlarmPlatform);
      const { session, store } = yield* offerConnection(subject);

      yield* native(() =>
        store.exec(
          "CREATE TRIGGER fail_attach BEFORE UPDATE OF whatsapp_bsuid ON users WHEN NEW.whatsapp_bsuid IS NOT NULL BEGIN SELECT RAISE(ABORT,'attach'); END"
        )
      );
      yield* native(() =>
        subject.directory.exec(
          "CREATE TRIGGER fail_settle BEFORE DELETE ON whatsapp_consent_exchanges BEGIN SELECT RAISE(ABORT,'settle'); END"
        )
      );

      expect((yield* subject.decide(session, "confirm")).status).toBe(503);
      expect(
        yield* native(() =>
          store.exec(
            "SELECT (SELECT count(*) FROM whatsapp_connection_settlements) AS intents,(SELECT count(*) FROM whatsapp_connection_settlements WHERE protocol='cancelled') AS cancelled"
          )
        )
      ).toEqual([{ intents: 1, cancelled: 1 }]);
      expect(yield* routesOf(subject.directory)).toEqual([{ n: 1 }]);

      yield* native(() => store.exec("DROP TRIGGER fail_attach"));
      yield* native(() => subject.directory.exec("DROP TRIGGER fail_settle"));

      const issued = yield* subject.call(session, whatsappConnectionPaths.issue, {});
      expect(issued.status).toBe(200);
      expect(yield* routesOf(subject.directory)).toEqual([{ n: 0 }]);
      expect(
        yield* native(() =>
          subject.directory.exec(
            "SELECT (SELECT count(*) FROM whatsapp_consent_exchanges) AS exchanges"
          )
        )
      ).toEqual([{ exchanges: 0 }]);
      expect(
        yield* native(() => store.exec("SELECT count(*) AS n FROM whatsapp_connection_settlements"))
      ).toEqual([{ n: 0 }]);
    })
  );
  test.effect("retries a committed connection settlement on the User alarm", () =>
    Effect.gen(function* () {
      const subject = yield* setupWith(nativeBrowserAlarmPlatform);
      const { session, store } = yield* offerConnection(subject);

      const [owner] = yield* Schema.decodeUnknownEffect(
        Schema.Array(Schema.Struct({ id: Schema.String }))
      )(yield* native(() => store.exec("SELECT id FROM users")));

      if (owner === undefined) return yield* Effect.die("Missing web User");

      const userStore = (yield* native(() =>
        subject.runtime.getDurableObjectNamespace("USER_STORE", "core")
      )).getByName(owner.id);

      yield* native(() =>
        subject.directory.exec(
          "CREATE TRIGGER fail_establish BEFORE UPDATE OF established ON whatsapp_routes BEGIN SELECT RAISE(ABORT,'establish'); END"
        )
      );

      expect((yield* subject.decide(session, "confirm")).status).toBe(200);
      expect(yield* establishedRoutes(subject.directory)).toEqual([{ n: 0 }]);
      expect(
        yield* native(() =>
          store.exec(
            "SELECT count(*) AS n FROM whatsapp_connection_settlements WHERE protocol='committed'"
          )
        )
      ).toEqual([{ n: 1 }]);

      yield* native(() => subject.directory.exec("DROP TRIGGER fail_establish"));
      const now = yield* Clock.currentTimeMillis;
      yield* native(() =>
        userStore.fetch("https://fixture.invalid/clocked-alarm?now=" + (now + 1000))
      );

      expect(yield* establishedRoutes(subject.directory)).toEqual([{ n: 1 }]);
      expect(
        yield* native(() => store.exec("SELECT count(*) AS n FROM whatsapp_connection_settlements"))
      ).toEqual([{ n: 0 }]);
    })
  );
  test.effect(
    "repairs a committed connection whose Directory route went missing instead of leaving the User falsely connected",
    () =>
      Effect.gen(function* () {
        const subject = yield* setupWith(nativeBrowserAlarmPlatform);
        const { session, store } = yield* offerConnection(subject);

        const [owner] = yield* Schema.decodeUnknownEffect(
          Schema.Array(Schema.Struct({ id: Schema.String }))
        )(yield* native(() => store.exec("SELECT id FROM users")));

        if (owner === undefined) return yield* Effect.die("Missing web User");

        const userStore = (yield* native(() =>
          subject.runtime.getDurableObjectNamespace("USER_STORE", "core")
        )).getByName(owner.id);

        yield* native(() =>
          subject.directory.exec(
            "CREATE TRIGGER fail_establish BEFORE UPDATE OF established ON whatsapp_routes BEGIN SELECT RAISE(ABORT,'establish'); END"
          )
        );

        expect((yield* subject.decide(session, "confirm")).status).toBe(200);
        expect(yield* establishedRoutes(subject.directory)).toEqual([{ n: 0 }]);
        expect(
          yield* native(() => store.exec("SELECT protocol FROM whatsapp_connection_settlements"))
        ).toEqual([{ protocol: "committed" }]);

        yield* native(() => subject.directory.exec("DROP TRIGGER fail_establish"));
        yield* native(() => subject.directory.exec("DELETE FROM whatsapp_routes"));
        yield* native(() => subject.directory.exec("DELETE FROM whatsapp_consent_exchanges"));

        const now = yield* Clock.currentTimeMillis;
        yield* native(() =>
          userStore.fetch("https://fixture.invalid/clocked-alarm?now=" + (now + 1000))
        );

        expect(yield* establishedRoutes(subject.directory)).toEqual([{ n: 1 }]);
        expect((yield* subject.standing(session)).body).toEqual({ status: "connected" });
        expect(
          yield* native(() =>
            store.exec(
              "SELECT (SELECT count(*) FROM whatsapp_connection_settlements) AS intents,(SELECT count(*) FROM users WHERE whatsapp_bsuid IS NOT NULL) AS identity"
            )
          )
        ).toEqual([{ intents: 0, identity: 1 }]);
      })
  );
  test.effect(
    "detaches the identity when another User holds the number of a missing committed connection",
    () =>
      Effect.gen(function* () {
        const subject = yield* setupWith(nativeBrowserAlarmPlatform);
        const { session, store } = yield* offerConnection(subject);

        const [owner] = yield* Schema.decodeUnknownEffect(
          Schema.Array(Schema.Struct({ id: Schema.String }))
        )(yield* native(() => store.exec("SELECT id FROM users")));

        if (owner === undefined) return yield* Effect.die("Missing web User");

        const userStore = (yield* native(() =>
          subject.runtime.getDurableObjectNamespace("USER_STORE", "core")
        )).getByName(owner.id);

        yield* native(() => userStore.fetch("https://fixture.invalid/hold-alarm"));
        yield* native(() =>
          subject.directory.exec(
            "CREATE TRIGGER fail_establish BEFORE UPDATE OF established ON whatsapp_routes BEGIN SELECT RAISE(ABORT,'establish'); END"
          )
        );
        expect((yield* subject.decide(session, "confirm")).status).toBe(200);
        yield* native(() => subject.directory.exec("DROP TRIGGER fail_establish"));

        const [identity] = yield* Schema.decodeUnknownEffect(
          Schema.Array(Schema.Struct({ portfolio: Schema.String, bsuid: Schema.String }))
        )(
          yield* native(() =>
            store.exec(
              "SELECT whatsapp_portfolio_id AS portfolio,whatsapp_bsuid AS bsuid FROM users"
            )
          )
        );

        if (identity === undefined) return yield* Effect.die("Missing WhatsApp identity");

        yield* native(() => subject.directory.exec("DELETE FROM whatsapp_routes"));
        yield* native(() =>
          subject.directory.exec(
            "INSERT INTO whatsapp_routes(portfolio,bsuid,user_id,attempt_id,committed) VALUES(?,?,?, 'held',1)",
            identity.portfolio,
            identity.bsuid,
            "10000000-0000-4000-8000-000000000902"
          )
        );
        yield* native(() => subject.directory.exec("DELETE FROM whatsapp_consent_exchanges"));

        const now = yield* Clock.currentTimeMillis;
        yield* native(() => userStore.fetch("https://fixture.invalid/resume-alarm"));
        yield* native(() =>
          userStore.fetch("https://fixture.invalid/clocked-alarm?now=" + (now + 1000))
        );
        expect((yield* subject.standing(session)).body).toEqual({ status: "expired" });
        expect(
          yield* native(() =>
            store.exec(
              "SELECT (SELECT count(*) FROM whatsapp_connection_settlements) AS intents,(SELECT count(*) FROM users WHERE whatsapp_bsuid IS NOT NULL) AS identity"
            )
          )
        ).toEqual([{ intents: 0, identity: 0 }]);
      })
  );
  test.effect.each([
    [
      "503",
      "CREATE TRIGGER fail_restore BEFORE INSERT ON whatsapp_routes BEGIN SELECT RAISE(ABORT,'offline'); END",
    ],
    [
      "404",
      "CREATE TRIGGER skip_restore BEFORE UPDATE OF established ON whatsapp_routes BEGIN SELECT RAISE(IGNORE); END",
    ],
  ] as const)(
    "defers a missing committed connection when the Directory restore answers %s",
    ([, trigger]) =>
      Effect.gen(function* () {
        const subject = yield* setupWith(nativeBrowserAlarmPlatform);
        const { session, store } = yield* offerConnection(subject);

        const [owner] = yield* Schema.decodeUnknownEffect(
          Schema.Array(Schema.Struct({ id: Schema.String }))
        )(yield* native(() => store.exec("SELECT id FROM users")));

        if (owner === undefined) return yield* Effect.die("Missing web User");

        const userStore = (yield* native(() =>
          subject.runtime.getDurableObjectNamespace("USER_STORE", "core")
        )).getByName(owner.id);

        yield* native(() => userStore.fetch("https://fixture.invalid/hold-alarm"));
        yield* native(() =>
          subject.directory.exec(
            "CREATE TRIGGER fail_establish BEFORE UPDATE OF established ON whatsapp_routes BEGIN SELECT RAISE(ABORT,'establish'); END"
          )
        );
        expect((yield* subject.decide(session, "confirm")).status).toBe(200);
        yield* native(() => subject.directory.exec("DROP TRIGGER fail_establish"));
        yield* native(() => subject.directory.exec("DELETE FROM whatsapp_routes"));
        yield* native(() => subject.directory.exec("DELETE FROM whatsapp_consent_exchanges"));
        yield* native(() => subject.directory.exec(trigger));

        const now = yield* Clock.currentTimeMillis;
        yield* native(() => userStore.fetch("https://fixture.invalid/resume-alarm"));
        yield* native(() =>
          userStore.fetch("https://fixture.invalid/clocked-alarm?now=" + (now + 1000))
        );

        expect((yield* subject.standing(session)).body).toEqual({ status: "connected" });
        expect(
          yield* native(() =>
            store.exec(
              "SELECT (SELECT count(*) FROM whatsapp_connection_settlements) AS intents,(SELECT count(*) FROM users WHERE whatsapp_bsuid IS NOT NULL) AS identity"
            )
          )
        ).toEqual([{ intents: 1, identity: 1 }]);
      })
  );
});
