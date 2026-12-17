import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Clock, Effect, Schema } from "effect";
import { afterAll, beforeAll, expect } from "vitest";
import { maxWhatsAppWebhookBytes } from "~/consent/declarations";
import {
  browserFrom,
  chatWith,
  freshBrowserSource,
  signedWebhook,
} from "~/test-support/browser-bootstrap.test-fixture";
import { freshBsuid } from "~/test-support/financial-user-store.test-fixture";
import { inboundWith } from "~/test-support/signed-whatsapp.test-fixture";
import {
  closeSharedNativeRuntimes,
  native,
  nativeBrowserPlatform,
  sharedNativeRuntime,
  warmSharedNativeRuntime,
} from "~/test-support/user-store.test-fixture";

const hostedDeployment = { OPENAI_API_KEY: "fixture-openai", HOSTED_AI_MODEL: "gpt-6-luna" };

const evidence =
  "SELECT (SELECT count(*) FROM whatsapp_consent_exchanges) AS exchanges,(SELECT count(*) FROM provider_routes) AS providers,(SELECT count(*) FROM whatsapp_routes) AS channels,(SELECT count(*) FROM bootstrap_admissions WHERE scope='whatsapp-sends') AS sends";

const setup = Effect.fn(function* (deployment: Readonly<Record<string, string>> = {}) {
  const { runtime } = yield* sharedNativeRuntime(nativeBrowserPlatform, deployment);
  const web = browserFrom(runtime, freshBrowserSource());
  const caller = freshBsuid();
  yield* web.pair;

  const directory = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "Directory", { name: "directory-v1" })
  );

  const exec = Effect.fn(function* (query: string, ...params: Array<string | number>) {
    return yield* native(() => directory.exec(query, ...params));
  });

  const send = Effect.fn(function* (options: Omit<Parameters<typeof chatWith>[1], "caller">) {
    const response = yield* chatWith(runtime, { caller, ...options });
    yield* native(() => response.arrayBuffer());

    return response.status;
  });

  const signup = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    expect(yield* send({ text: "Hola" })).toBe(200);

    const accepted = yield* inboundWith(runtime, {
      caller,
      reply: "wamid.signup",
      occurredMs: now + 2000,
      content: {
        type: "interactive",
        interactive: {
          type: "button_reply",
          button_reply: { id: "fidy-consent-accept", title: "Acepto" },
        },
      },
    });

    expect(accepted.status).toBe(200);
    yield* native(() => accepted.arrayBuffer());

    const [row] = yield* Schema.decodeUnknownEffect(
      Schema.Array(Schema.Struct({ user_id: Schema.String }))
    )(yield* exec("SELECT user_id FROM whatsapp_routes WHERE established=1 AND bsuid=?", caller));

    if (row === undefined) return yield* Effect.die("Missing registered chat");

    return { userId: row.user_id, occurredMs: now + 2000 };
  });

  return { caller, runtime, web, exec, send, signup };
});

beforeAll(() =>
  Promise.all([
    nativeBrowserPlatform.pipe(warmSharedNativeRuntime({}))(),
    nativeBrowserPlatform.pipe(warmSharedNativeRuntime(hostedDeployment))(),
  ])
);

afterAll(closeSharedNativeRuntimes);

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  test.effect(
    "rejects invalid signatures and oversized streams before charging an invitation or reserving an identity",
    () =>
      Effect.gen(function* () {
        const { runtime, exec, send } = yield* setup();
        const before = yield* exec(evidence);
        expect(yield* send({ text: "Hola", secret: "incorrect" })).toBe(401);
        const bytes = new Uint8Array(maxWhatsAppWebhookBytes + 1);
        const tooLarge = yield* signedWebhook(runtime, bytes, "test-kapso-secret");
        expect(tooLarge.status).toBe(413);
        yield* native(() => tooLarge.arrayBuffer());
        expect(yield* exec(evidence)).toEqual(before);
      })
  );
  test.effect.each(["123456789012345", "8444555566667"])(
    "stores the contextual reply and limits the signed phone to the configured sandbox on endpoint %s",
    (endpoint) =>
      Effect.gen(function* () {
        const { runtime, send, signup } = yield* setup(hostedDeployment);

        const { userId, occurredMs } = yield* signup;

        const storage = yield* native(() =>
          runtime.unsafeGetDurableObjectStorage("core", "UserStore", { name: userId })
        );

        const request = {
          text: "¿Qué gasté hoy?",
          occurredMs,
          message: "wamid.turn." + endpoint,
          reply: "wamid.original",
          endpoint,
        };

        expect(yield* send({ ...request, secret: "incorrect" })).toBe(401);
        expect(yield* send(request)).toBe(202);
        expect(yield* send(request)).toBe(202);
        expect(
          yield* native(() =>
            storage.exec("SELECT message,reply_to,sandbox_phone FROM hosted_whatsapp_inbound")
          )
        ).toEqual([
          {
            message: request.message,
            reply_to: request.reply,
            sandbox_phone: endpoint === "123456789012345" ? "+573001234567" : null,
          },
        ]);
      })
  );
  test.effect(
    "approves a Browser Login pairing only from the caller of an established WhatsApp-created User",
    () =>
      Effect.gen(function* () {
        const { caller, runtime, web, signup } = yield* setup();
        yield* signup;
        const created = yield* web.post("/web/pairings", {});

        const pairing = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            publicCode: Schema.String,
            pairingId: Schema.String,
            privateVerifier: Schema.String,
          })
        )(yield* native(() => created.json()));

        const text = "Aprueba el código de inicio de sesión " + pairing.publicCode;
        const foreign = yield* chatWith(runtime, { text, caller: freshBsuid() });
        expect(foreign.ok).toBe(false);
        yield* native(() => foreign.arrayBuffer());
        const approved = yield* chatWith(runtime, { text, caller });
        expect(approved.status).toBe(200);
        yield* native(() => approved.arrayBuffer());
        const redeemed = yield* web.post("/web/pairings/redeem", pairing);
        expect(redeemed.headers.get("set-cookie")).toContain("__Host-fidy_session=");
        yield* native(() => redeemed.arrayBuffer());
      })
  );
});
