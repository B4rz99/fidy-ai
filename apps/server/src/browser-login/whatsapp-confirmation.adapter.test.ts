import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Clock, Effect, Order, Schema } from "effect";
import type { Miniflare } from "miniflare";
import { expect } from "vitest";
import { browserLoginApprovalMessage } from "./declarations";
import { browser, chatWith } from "~/test-support/browser-bootstrap.test-fixture";
import { native, nativeBrowserPlatform } from "~/test-support/user-store.test-fixture";
import {
  type SentButton,
  appFixtureUsers,
  prepareFixtureUser,
  sentWhatsAppMessages,
  tapButton,
} from "~/web-session/app-login.test-fixture";
import { participantCleanupUrl } from "~/erasure-store/erasure-store-contract";
import { erasureRegistryName } from "~/erasure/erasure-contract";

const { alice, bob } = appFixtureUsers;

const Pairing = Schema.Struct({
  pairingId: Schema.String,
  privateVerifier: Schema.String,
  publicCode: Schema.String,
  confirmationNumber: Schema.Int,
});

const setup = Effect.gen(function* () {
  const runtime: Miniflare = yield* (yield* nativeBrowserPlatform)();
  yield* prepareFixtureUser(runtime, alice);
  yield* prepareFixtureUser(runtime, bob);
  const web = browser(runtime);

  const directory = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "Directory", { name: "directory-v1" })
  );

  const sent = sentWhatsAppMessages(runtime);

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
    button: SentButton,
    options: Partial<Parameters<typeof tapButton>[2]> = {}
  ) {
    const response = yield* tapButton(runtime, button, { caller: alice.caller, ...options });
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

const eraseFromDirectory = Effect.fn(function* (runtime: Miniflare, userId: string) {
  const reference = "20000000-0000-4000-8000-000000000902";

  const erasure = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "Erasure", { name: erasureRegistryName })
  );

  const directory = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "Directory", { name: "directory-v1" })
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

  return yield* native(() =>
    owner.fetch(participantCleanupUrl, {
      method: "POST",
      body: JSON.stringify({ userId, reference, requestedAtMs: 1, action: "clean" }),
    })
  );
});

const titlesOf = ({
  buttons,
}: Readonly<{ buttons: ReadonlyArray<SentButton> }>): ReadonlyArray<string> =>
  buttons.map(({ title }) => title);

const orderedText = (titles: ReadonlyArray<string>): string => titles.join(" ");

const sortedText = (titles: ReadonlyArray<string>): string =>
  orderedText(titles.toSorted(Order.String));

const askedTooOften =
  "Hiciste varios intentos seguidos. Espera unos minutos y vuelve a intentarlo.";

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

  test.effect("offers the same three numbers in an order drawn for each request", () =>
    Effect.gen(function* () {
      const { start, ask, sent } = yield* setup;
      const pairing = yield* start;

      yield* Effect.replicateEffect(ask(pairing.publicCode), 5);
      yield* Effect.replicateEffect(ask(pairing.publicCode, { caller: bob.caller }), 5);

      const offered = (yield* sent).map(titlesOf);

      expect(offered).toHaveLength(10);
      expect(new Set(offered.map(sortedText)).size).toBe(1);
      expect(new Set(offered.map(orderedText)).size).toBeGreaterThan(1);
    })
  );

  test.effect("tells a User who asks a sixth time to wait, once, and then stays silent", () =>
    Effect.gen(function* () {
      const { start, ask, sent } = yield* setup;
      const pairing = yield* start;

      expect(yield* Effect.replicateEffect(ask(pairing.publicCode), 8)).toEqual([
        200, 200, 200, 200, 200, 200, 429, 429,
      ]);

      const replies = yield* sent;

      expect(replies.map(({ buttons }) => buttons.length)).toEqual([3, 3, 3, 3, 3, 0]);
      expect(replies.at(-1)?.body).toBe(askedTooOften);

      expect(yield* ask(pairing.publicCode, { caller: bob.caller })).toBe(200);
      expect((yield* sent).at(-1)?.buttons).toHaveLength(3);
    })
  );

  test.effect("asks nothing for a code that expired before the message was sent", () =>
    Effect.gen(function* () {
      const { start, ask, directory, sent } = yield* setup;
      const pairing = yield* start;
      const now = yield* Clock.currentTimeMillis;
      yield* native(() => directory.exec("UPDATE browser_pairings SET expires_at_ms=?", now - 1));

      expect(yield* ask(pairing.publicCode)).toBe(409);
      expect(yield* sent).toEqual([]);
    })
  );

  test.effect("asks nothing once the global WhatsApp send limit is spent", () =>
    Effect.gen(function* () {
      const { start, ask, directory, sent } = yield* setup;
      const pairing = yield* start;
      yield* native(() =>
        directory.exec(
          "WITH RECURSIVE n(i) AS(VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<1000) INSERT INTO bootstrap_admissions(scope,expires_at_ms) SELECT 'whatsapp-sends',4102444800000 FROM n"
        )
      );

      expect(yield* ask(pairing.publicCode)).toBe(429);
      expect(yield* sent).toEqual([]);
      expect(
        yield* native(() =>
          directory.exec("SELECT count(*) AS requests FROM channel_confirmations")
        )
      ).toEqual([{ requests: 0 }]);
    })
  );

  test.effect("counts requests for codes that already expired against the User's limit", () =>
    Effect.gen(function* () {
      const { start, ask, directory, sent } = yield* setup;
      const spent = yield* start;
      yield* Effect.replicateEffect(ask(spent.publicCode), 5);
      const now = yield* Clock.currentTimeMillis;
      yield* native(() => directory.exec("UPDATE browser_pairings SET expires_at_ms=?", now - 1));
      const next = yield* start;

      yield* ask(next.publicCode);
      expect((yield* sent).at(-1)).toEqual({ body: askedTooOften, buttons: [] });
    })
  );

  test.effect("lets only the first of two numbers tapped together decide the login", () =>
    Effect.gen(function* () {
      const { asked, tap, sent, redeem } = yield* setup;
      const { pairing, right, wrong } = yield* asked;
      const asking = (yield* sent).length;

      yield* Effect.all([tap(wrong), tap(right)], { concurrency: "unbounded" });
      const answers = (yield* sent).slice(asking).map(({ body }) => body);
      const outcome = yield* redeem(pairing);

      expect([
        { answers: ["Listo. Ya puedes volver a Fidy."], outcome: completedLogin },
        { answers: ["Listo, no permití el acceso."], outcome: refusedLogin },
      ]).toContainEqual({ answers, outcome });
    })
  );

  test.effect("erases one User's requests, refuses new ones and keeps another User's", () =>
    Effect.gen(function* () {
      const { runtime, directory, start, ask } = yield* setup;
      const pairing = yield* start;
      expect(yield* ask(pairing.publicCode)).toBe(200);
      expect(yield* ask(pairing.publicCode, { caller: bob.caller })).toBe(200);

      const cleaned = yield* eraseFromDirectory(runtime, alice.userId);

      expect(cleaned.status).toBe(200);
      expect(yield* ask(pairing.publicCode)).toBe(503);
      expect(
        yield* native(() =>
          directory.exec(
            "SELECT (SELECT group_concat(user_id) FROM channel_confirmations) AS requests,(SELECT count(*) FROM bootstrap_admissions WHERE scope=?) AS admissions",
            "login:" + alice.userId
          )
        )
      ).toEqual([{ requests: bob.userId, admissions: 0 }]);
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
      expect(yield* redeem(pairing)).toEqual(pendingLogin);

      yield* native(() => store.exec("DROP TRIGGER fail_handoff"));
      expect(yield* tap(right, { message: "wamid.tap" })).toBe(200);
      expect((yield* sent).at(-1)?.body).toBe("Listo. Ya puedes volver a Fidy.");
      expect(yield* redeem(pairing)).toEqual(completedLogin);
    })
  );

  test.effect("records when it deleted the last trace of an erased User's login requests", () =>
    Effect.gen(function* () {
      const { runtime, directory, start, ask } = yield* setup;
      const { publicCode } = yield* start;
      expect(yield* ask(publicCode)).toBe(200);
      yield* native(() => directory.exec("DELETE FROM channel_confirmations"));
      const before = yield* Clock.currentTimeMillis;

      expect((yield* eraseFromDirectory(runtime, alice.userId)).status).toBe(200);
      expect(
        yield* native(() =>
          directory.exec(
            "SELECT last_erased_at_ms>=? AS recorded FROM erasure_barriers WHERE user_id=?",
            before,
            alice.userId
          )
        )
      ).toEqual([{ recorded: 1 }]);
    })
  );
});
