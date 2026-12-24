import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Clock, Effect, Schema } from "effect";
import type { Miniflare } from "miniflare";
import { expect } from "vitest";
import { browserLoginApprovalMessage } from "~/browser-login/declarations";
import { browser, chatWith } from "~/test-support/browser-bootstrap.test-fixture";
import { inboundWith } from "~/test-support/signed-whatsapp.test-fixture";
import { native, nativeBrowserPlatform } from "~/test-support/user-store.test-fixture";
import { appFixtureUsers, prepareFixtureUser } from "~/web-session/app-login.test-fixture";

const { alice, bob } = appFixtureUsers;

const Pairing = Schema.Struct({
  pairingId: Schema.String,
  privateVerifier: Schema.String,
  publicCode: Schema.String,
  confirmationNumber: Schema.Int,
});

const Button = Schema.Struct({ id: Schema.String, title: Schema.String });

type Button = typeof Button.Type;

const Sent = Schema.Struct({
  text: Schema.optionalKey(Schema.Struct({ body: Schema.String })),
  interactive: Schema.optionalKey(
    Schema.Struct({
      body: Schema.Struct({ text: Schema.String }),
      action: Schema.Struct({ buttons: Schema.Array(Schema.Struct({ reply: Button })) }),
    })
  ),
});

const SentMessages = Sent.pipe(Schema.fromJsonString, Schema.Array);

const offeredNumbers = ({ buttons }: Readonly<{ buttons: ReadonlyArray<Button> }>): string =>
  buttons.map(({ title }) => title).join(" ");

type FixtureProvider = Readonly<{ fetch: (url: string) => Promise<Response> }>;

const setup = Effect.gen(function* () {
  const runtime: Miniflare = yield* (yield* nativeBrowserPlatform)();
  yield* prepareFixtureUser(runtime, alice);
  yield* prepareFixtureUser(runtime, bob);
  const web = browser(runtime);

  const directory = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "Directory", { name: "directory-v1" })
  );

  const { FIXTURE_PROVIDER } = yield* native(() =>
    runtime.getBindings<{ FIXTURE_PROVIDER: FixtureProvider }>("core")
  );

  const sent = Effect.gen(function* () {
    const reply = yield* native(() => FIXTURE_PROVIDER.fetch("https://kapso.fixture.invalid/sent"));

    const messages = yield* Schema.decodeUnknownEffect(SentMessages)(
      yield* native(() => reply.json())
    );

    return messages.map(({ text, interactive }) => ({
      body: interactive?.body.text ?? text?.body,
      buttons: (interactive?.action.buttons ?? []).map(({ reply: button }) => button),
    }));
  });

  const start = Effect.gen(function* () {
    const created = yield* web.post("/web/pairings", {});

    return yield* Schema.decodeUnknownEffect(Pairing)(yield* native(() => created.json()));
  });

  const ask = Effect.fn(function* (
    publicCode: string,
    options: Partial<Parameters<typeof chatWith>[1]> = {}
  ) {
    const response = yield* chatWith(runtime, {
      caller: alice.caller,
      text: browserLoginApprovalMessage(publicCode),
      ...options,
    });

    yield* native(() => response.arrayBuffer());

    return response.status;
  });

  const tap = Effect.fn(function* (
    button: Button,
    options: Partial<Parameters<typeof inboundWith>[1]> = {}
  ) {
    const response = yield* inboundWith(runtime, {
      caller: alice.caller,
      ...options,
      content: {
        type: "interactive",
        interactive: { type: "button_reply", button_reply: button },
      },
    });

    yield* native(() => response.arrayBuffer());

    return response.status;
  });

  const redeem = Effect.fn(function* (pairing: typeof Pairing.Type) {
    const response = yield* web.post("/web/pairings/redeem", pairing);
    yield* native(() => response.arrayBuffer());
    yield* native(() => directory.exec("UPDATE browser_pairings SET last_poll_ms=NULL"));

    return { status: response.status, session: response.headers.get("set-cookie") !== null };
  });

  const asked = Effect.gen(function* () {
    const pairing = yield* start;
    expect(yield* ask(pairing.publicCode)).toBe(200);
    const prompt = (yield* sent).at(-1);
    const buttons = prompt?.buttons ?? [];
    const right = buttons.find(({ title }) => title === String(pairing.confirmationNumber));
    const wrong = buttons.find(({ title }) => title !== String(pairing.confirmationNumber));

    if (right === undefined || wrong === undefined) {
      return yield* Effect.die("WhatsApp did not offer the number on the screen");
    }

    return { pairing, prompt, right, wrong };
  });

  return { runtime, directory, start, ask, asked, tap, sent, redeem };
});

const pendingLogin = { status: 202, session: false };

const refusedLogin = { status: 400, session: false };

const completedLogin = { status: 200, session: true };

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  test.effect(
    "asks which of three numbers is on the screen and signs in only after the matching one is tapped",
    () =>
      Effect.gen(function* () {
        const { asked, tap, sent, redeem } = yield* setup;
        const { pairing, prompt, right } = yield* asked;

        expect(prompt?.body).toBe(
          `Permitir el acceso a tu cuenta de Fidy en el dispositivo que muestra el código «${pairing.publicCode}». Toca el número que ves en esa pantalla.`
        );
        expect(new Set(prompt?.buttons.map(({ title }) => title)).size).toBe(3);
        expect(yield* redeem(pairing)).toEqual(pendingLogin);

        expect(yield* tap(right)).toBe(200);
        expect((yield* sent).at(-1)).toEqual({
          body: "Listo. Ya puedes volver a Fidy.",
          buttons: [],
        });
        expect(yield* redeem(pairing)).toEqual(completedLogin);
      })
  );

  test.effect(
    "ends the login when another number is tapped, even if the matching one is tapped afterwards",
    () =>
      Effect.gen(function* () {
        const { asked, tap, sent, redeem } = yield* setup;
        const { pairing, right, wrong } = yield* asked;

        expect(yield* tap(wrong)).toBe(200);
        expect((yield* sent).at(-1)).toEqual({ body: "Listo, no permití el acceso.", buttons: [] });
        const replies = (yield* sent).length;
        yield* tap(right);

        expect(yield* redeem(pairing)).toEqual(refusedLogin);
        expect(yield* sent).toHaveLength(replies);
      })
  );

  test.effect.each([
    ["another WhatsApp User", { caller: bob.caller }],
    ["another Fidy phone number", { endpoint: "8444555566667" }],
  ] as const)("ignores the matching number tapped from %s", ([, origin]) =>
    Effect.gen(function* () {
      const { asked, tap, sent, redeem } = yield* setup;
      const { pairing, right } = yield* asked;
      const replies = (yield* sent).length;

      expect(yield* tap(right, origin)).toBe(409);
      expect(yield* sent).toHaveLength(replies);
      expect(yield* redeem(pairing)).toEqual(pendingLogin);

      expect(yield* tap(right)).toBe(200);
      expect(yield* redeem(pairing)).toEqual(completedLogin);
    })
  );

  test.effect("does not approve a login whose code expired before the number was tapped", () =>
    Effect.gen(function* () {
      const { asked, directory, tap, sent, redeem } = yield* setup;
      const { pairing, right } = yield* asked;
      const replies = (yield* sent).length;
      const now = yield* Clock.currentTimeMillis;

      yield* native(() => directory.exec("UPDATE browser_pairings SET expires_at_ms=?", now - 1));

      expect(yield* tap(right)).toBe(409);
      expect(yield* sent).toHaveLength(replies);
      expect(yield* redeem(pairing)).toEqual(refusedLogin);
    })
  );

  test.effect("answers a redelivered message and a redelivered tap once", () =>
    Effect.gen(function* () {
      const { start, ask, tap, sent } = yield* setup;
      const pairing = yield* start;
      const message = "wamid.approval";

      expect(yield* ask(pairing.publicCode, { message })).toBe(200);
      expect(yield* ask(pairing.publicCode, { message })).toBe(200);
      expect(yield* sent).toHaveLength(1);

      const right = (yield* sent)[0]?.buttons.find(
        ({ title }) => title === String(pairing.confirmationNumber)
      );

      if (right === undefined) return yield* Effect.die("Missing number button");

      expect(yield* tap(right, { message: "wamid.tap" })).toBe(200);
      expect(yield* tap(right, { message: "wamid.tap" })).toBe(200);
      expect(yield* sent).toHaveLength(2);
    })
  );

  test.effect(
    "offers the same three numbers when the message is sent again and stops after five requests",
    () =>
      Effect.gen(function* () {
        const { start, ask, sent } = yield* setup;
        const pairing = yield* start;

        const statuses = yield* Effect.forEach(Array.from({ length: 6 }), () =>
          ask(pairing.publicCode)
        );

        const offered = (yield* sent).map(offeredNumbers);

        expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
        expect(offered).toHaveLength(5);
        expect(new Set(offered).size).toBe(1);
      })
  );

  test.effect("finishes an approval that the User's store could not record on the first try", () =>
    Effect.gen(function* () {
      const { asked, tap, sent, redeem, runtime } = yield* setup;
      const { pairing, right } = yield* asked;
      const replies = (yield* sent).length;

      const store = yield* native(() =>
        runtime.unsafeGetDurableObjectStorage("core", "UserStore", { name: alice.userId })
      );

      yield* native(() =>
        store.exec(
          "CREATE TRIGGER fail_handoff BEFORE INSERT ON browser_handoffs BEGIN SELECT RAISE(ABORT,'fixture_unavailable'); END"
        )
      );
      expect(yield* tap(right, { message: "wamid.tap" })).toBe(503);
      expect(yield* sent).toHaveLength(replies);

      yield* native(() => store.exec("DROP TRIGGER fail_handoff"));
      expect(yield* tap(right, { message: "wamid.tap" })).toBe(200);
      expect((yield* sent).at(-1)?.body).toBe("Listo. Ya puedes volver a Fidy.");
      expect(yield* redeem(pairing)).toEqual(completedLogin);
    })
  );
});
