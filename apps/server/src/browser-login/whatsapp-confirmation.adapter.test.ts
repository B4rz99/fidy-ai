import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Clock, Effect, Schema } from "effect";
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

const offeredNumbers = ({ buttons }: Readonly<{ buttons: ReadonlyArray<SentButton> }>): string =>
  buttons.map(({ title }) => title).join(" ");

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
    "offers the numbers in the order drawn each time the message is sent and stops after five requests",
    () =>
      Effect.gen(function* () {
        const { directory, start, ask, sent } = yield* setup;
        const pairing = yield* start;

        yield* native(() =>
          directory.exec(
            "UPDATE browser_pairings SET login_number_challenge=?",
            JSON.stringify({ matching: 12, offered: [83, 12, 47] })
          )
        );

        const statuses = yield* Effect.forEach(Array.from({ length: 6 }), () =>
          ask(pairing.publicCode)
        );

        const offered = (yield* sent).map(offeredNumbers);

        expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
        expect(offered).toEqual(Array.from({ length: 5 }, () => "83 12 47"));
      })
  );

  test.effect("counts requests for codes that already expired against the User's limit", () =>
    Effect.gen(function* () {
      const { start, ask, directory } = yield* setup;
      const spent = yield* start;
      yield* Effect.replicateEffect(ask(spent.publicCode), 5);
      const now = yield* Clock.currentTimeMillis;
      yield* native(() => directory.exec("UPDATE browser_pairings SET expires_at_ms=?", now - 1));
      const next = yield* start;

      expect(yield* ask(next.publicCode)).toBe(429);
      expect(yield* ask(next.publicCode, { caller: bob.caller })).toBe(200);
    })
  );

  test.effect("never approves when the matching number and another are tapped together", () =>
    Effect.gen(function* () {
      const { asked, tap, redeem } = yield* setup;
      const { pairing, right, wrong } = yield* asked;

      yield* Effect.all([tap(wrong), tap(right)], { concurrency: "unbounded" });
      const outcome = yield* redeem(pairing);
      yield* tap(right);
      yield* tap(wrong);

      expect([refusedLogin, completedLogin]).toContainEqual(outcome);
      expect(yield* redeem(pairing)).toEqual(refusedLogin);
    })
  );

  test.effect("erases one User's requests, refuses new ones and keeps another User's", () =>
    Effect.gen(function* () {
      const { runtime, directory, start, ask } = yield* setup;
      const pairing = yield* start;
      const reference = "20000000-0000-4000-8000-000000000902";
      expect(yield* ask(pairing.publicCode)).toBe(200);
      expect(yield* ask(pairing.publicCode, { caller: bob.caller })).toBe(200);

      const erasure = yield* native(() =>
        runtime.unsafeGetDurableObjectStorage("core", "Erasure", { name: erasureRegistryName })
      );

      yield* native(() =>
        erasure.exec(
          "INSERT INTO erasure_cases(user_id,reference,requested_at_ms,state,next_check_ms) VALUES(?,?,1,'ExternalPending',4102444800000)",
          alice.userId,
          reference
        )
      );
      yield* native(() =>
        directory.exec(
          "INSERT INTO erasure_barriers(user_id,reference,requested_at_ms) VALUES(?,?,1)",
          alice.userId,
          reference
        )
      );

      const owner = (yield* native(() =>
        runtime.getDurableObjectNamespace("DIRECTORY", "core")
      )).getByName("directory-v1");

      const cleaned = yield* native(() =>
        owner.fetch(participantCleanupUrl, {
          method: "POST",
          body: JSON.stringify({
            userId: alice.userId,
            reference,
            requestedAtMs: 1,
            action: "clean",
          }),
        })
      );

      expect(cleaned.status).toBe(200);
      expect(yield* ask(pairing.publicCode)).not.toBe(200);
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

      yield* native(() => store.exec("DROP TRIGGER fail_handoff"));
      expect(yield* tap(right, { message: "wamid.tap" })).toBe(200);
      expect((yield* sent).at(-1)?.body).toBe("Listo. Ya puedes volver a Fidy.");
      expect(yield* redeem(pairing)).toEqual(completedLogin);
    })
  );
});
