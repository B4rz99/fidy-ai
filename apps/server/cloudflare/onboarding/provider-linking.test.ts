import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Clock, Effect, Schema } from "effect";
import type { Miniflare } from "miniflare";
import { expect } from "vitest";
import { BackupRecoveryCode } from "../../src/core/recovery/contract";
import { browserSessionBindingHeader } from "../../src/shell/browser-transport/contract";
import type { AuthenticationProvider } from "../../src/shell/provider-authentication/contract";
import {
  browser,
  chatWith,
  linkingBrowser,
  loginOnlyBrowser,
} from "../browser-bootstrap.test-fixture";
import { inboundWith } from "../signed-whatsapp.test-fixture";
import { native, nativeBrowserPlatform } from "../user-store.test-fixture";

const Pairing = Schema.Struct({
  publicCode: Schema.String,
  pairingId: Schema.String,
  privateVerifier: Schema.String,
});

const acepto = {
  type: "interactive",
  interactive: {
    type: "button_reply",
    button_reply: { id: "fidy-consent-accept", title: "Acepto" },
  },
} as const;

const signupOnWhatsApp = Effect.fn(function* (runtime: Miniflare, caller: string) {
  const greeting = yield* chatWith(runtime, { caller, text: "Hola" });
  expect(greeting.status).toBe(200);
  yield* native(() => greeting.arrayBuffer());
  const now = yield* Clock.currentTimeMillis;

  const accepted = yield* inboundWith(runtime, {
    caller,
    reply: "wamid.signup",
    occurredMs: now + 2000,
    content: acepto,
  });

  expect(accepted.status).toBe(200);
  yield* native(() => accepted.arrayBuffer());
});

type WebSession = Readonly<{ cookie: string; binding: string }>;

const signInFromWhatsApp = Effect.fn(function* (runtime: Miniflare, caller: string) {
  const web = browser(runtime);
  const created = yield* web.post("/web/pairings", {});
  const pairing = yield* Schema.decodeUnknownEffect(Pairing)(yield* native(() => created.json()));

  const approval = yield* chatWith(runtime, {
    caller,
    text: "Aprueba el código de inicio de sesión " + pairing.publicCode,
  });

  expect(approval.status).toBe(200);
  yield* native(() => approval.arrayBuffer());
  const redeemed = yield* web.post("/web/pairings/redeem", pairing);
  const cookie = (redeemed.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  yield* native(() => redeemed.arrayBuffer());

  const bound = yield* native(() =>
    runtime.dispatchFetch(web.api + "/web/session/binding", {
      headers: { ...web.headers, cookie },
    })
  );

  const { binding } = yield* Schema.decodeUnknownEffect(Schema.Struct({ binding: Schema.String }))(
    yield* native(() => bound.json())
  );

  return { cookie, binding } satisfies WebSession;
});

const linkProvider = Effect.fn(function* (
  runtime: Miniflare,
  session: WebSession,
  { provider, subject }: Readonly<{ provider: AuthenticationProvider; subject: string }>
) {
  const web = linkingBrowser(runtime);
  const { proof } = yield* web.login(subject, { provider, scenario: "valid" });

  return yield* native(() =>
    runtime.dispatchFetch(web.api + `/web/providers/${provider}/link`, {
      method: "POST",
      headers: {
        ...web.headers,
        cookie: session.cookie,
        [browserSessionBindingHeader]: session.binding,
      },
      body: JSON.stringify(proof),
    })
  );
});

const ApplicationContext = Schema.Struct({
  initial: Schema.Struct({ providerCredential: Schema.String }),
});

const providerCredential = Effect.fn(function* (runtime: Miniflare, session: WebSession) {
  const web = browser(runtime);

  const response = yield* native(() =>
    runtime.dispatchFetch(web.api + "/web/session/binding?context=application", {
      headers: { ...web.headers, cookie: session.cookie },
    })
  );

  const context = yield* Schema.decodeUnknownEffect(ApplicationContext)(
    yield* native(() => response.json())
  );

  return context.initial.providerCredential;
});

const Linked = Schema.Struct({
  status: Schema.Literal("linked"),
  backupRecoveryCode: BackupRecoveryCode,
});

it.layer(NodeFileSystem.layer, { excludeTestServices: true })((test) => {
  test.effect(
    "links Google to a WhatsApp-created User, discloses one BackupRecoveryCode and lets Google sign in to that same User",
    () =>
      Effect.gen(function* () {
        const runtime = yield* (yield* nativeBrowserPlatform)();
        yield* signupOnWhatsApp(runtime, "CO.Linker");
        const session = yield* signInFromWhatsApp(runtime, "CO.Linker");
        expect(yield* providerCredential(runtime, session)).toBe("missing");

        const linked = yield* linkProvider(runtime, session, {
          provider: "google",
          subject: "linker",
        });

        expect(linked.status).toBe(200);
        yield* Schema.decodeUnknownEffect(Linked)(yield* native(() => linked.json()));
        expect(yield* providerCredential(runtime, session)).toBe("established");

        const login = loginOnlyBrowser(runtime);
        const { proof } = yield* login.login("linker", { provider: "google", scenario: "valid" });
        const completed = yield* login.post("/web/providers/google/complete", proof);
        expect(yield* native(() => completed.json())).toEqual({ status: "approved" });
      })
  );
  test.effect(
    "refuses a provider credential that belongs to another User without merging, then links a free one",
    () =>
      Effect.gen(function* () {
        const runtime = yield* (yield* nativeBrowserPlatform)();
        const web = browser(runtime);
        const owner = yield* web.verified("taken");
        const created = yield* web.post("/web/providers/google/complete", owner.proof);
        expect(yield* native(() => created.json())).toMatchObject({ status: "created" });

        yield* signupOnWhatsApp(runtime, "CO.Latecomer");
        const session = yield* signInFromWhatsApp(runtime, "CO.Latecomer");

        const taken = yield* linkProvider(runtime, session, {
          provider: "google",
          subject: "taken",
        });

        expect(taken.status).toBe(409);
        expect(yield* native(() => taken.json())).toEqual({ status: "owned" });

        const free = yield* linkProvider(runtime, session, {
          provider: "microsoft",
          subject: "free",
        });

        expect(free.status).toBe(200);
        yield* Schema.decodeUnknownEffect(Linked)(yield* native(() => free.json()));
      })
  );
  test.effect(
    "links nothing when the User's commit fails and links on retry without a stale reservation",
    () =>
      Effect.gen(function* () {
        const runtime = yield* (yield* nativeBrowserPlatform)();
        yield* signupOnWhatsApp(runtime, "CO.Retry");
        const session = yield* signInFromWhatsApp(runtime, "CO.Retry");

        const directory = yield* native(() =>
          runtime.unsafeGetDurableObjectStorage("core", "Directory", { name: "directory-v1" })
        );

        const [route] = yield* Schema.decodeUnknownEffect(
          Schema.Array(Schema.Struct({ user_id: Schema.String }))
        )(yield* native(() => directory.exec("SELECT user_id FROM whatsapp_routes")));

        if (route === undefined) return yield* Effect.die("Missing WhatsApp-created User");

        const store = yield* native(() =>
          runtime.unsafeGetDurableObjectStorage("core", "UserStore", { name: route.user_id })
        );

        yield* native(() =>
          store.exec(
            "CREATE TRIGGER refuse_recovery BEFORE INSERT ON backup_recovery_credentials BEGIN SELECT RAISE(ABORT,'offline'); END"
          )
        );

        const failed = yield* linkProvider(runtime, session, {
          provider: "google",
          subject: "retry",
        });

        expect(failed.status).toBe(503);
        yield* native(() => failed.arrayBuffer());

        const login = loginOnlyBrowser(runtime);
        const { proof } = yield* login.login("retry", { provider: "google", scenario: "valid" });
        const refused = yield* login.post("/web/providers/google/complete", proof);
        expect(refused.status).toBe(400);
        yield* native(() => refused.arrayBuffer());

        yield* native(() => store.exec("DROP TRIGGER refuse_recovery"));

        const linked = yield* linkProvider(runtime, session, {
          provider: "google",
          subject: "retry",
        });

        expect(linked.status).toBe(200);
        yield* Schema.decodeUnknownEffect(Linked)(yield* native(() => linked.json()));
      })
  );
});
