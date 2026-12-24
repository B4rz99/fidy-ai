import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Clock, Effect, Schema } from "effect";
import type { DurableObjectStorageHandle, Miniflare } from "miniflare";
import { expect } from "vitest";
import { BackupRecoveryCode } from "~/recovery/model.pure";
import { browserSessionBindingHeader } from "~/browser-transport/declarations";
import type { AuthenticationProvider } from "~/provider-authentication/declarations";
import {
  browser,
  chatWith,
  linkingBrowser,
  loginOnlyBrowser,
} from "~/test-support/browser-bootstrap.test-fixture";
import { inboundWith } from "~/test-support/signed-whatsapp.test-fixture";
import { native, nativeBrowserPlatform } from "~/test-support/user-store.test-fixture";
import { browserOrigins } from "~/runtime/runtime-contract";
import { approvePairingAs } from "~/web-session/app-login.test-fixture";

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

  const approval = yield* approvePairingAs(runtime, caller, pairing.publicCode);

  expect(approval.status).toBe(200);
  yield* native(() => approval.arrayBuffer());
  const redeemed = yield* web.post("/web/pairings/redeem", pairing);
  const setCookie = redeemed.headers.get("set-cookie");

  if (setCookie === null) return yield* Effect.die("Missing session cookie");
  const [cookie] = setCookie.split(";");

  if (cookie === undefined) return yield* Effect.die("Missing session cookie");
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

const origin = browserOrigins.production;

type LinkRequest = Readonly<{
  provider: AuthenticationProvider;
  body: unknown;
  origin: string;
}>;

const postLink = (
  runtime: Miniflare,
  session: WebSession,
  request: LinkRequest
): Effect.Effect<Awaited<ReturnType<Miniflare["dispatchFetch"]>>> => {
  const web = linkingBrowser(runtime);

  return native(() =>
    runtime.dispatchFetch(web.api + `/web/providers/${request.provider}/link`, {
      method: "POST",
      headers: {
        ...web.headers,
        origin: request.origin,
        cookie: session.cookie,
        [browserSessionBindingHeader]: session.binding,
      },
      body: JSON.stringify(request.body),
    })
  );
};

const verifiedLinkProof = Effect.fn(function* (
  runtime: Miniflare,
  { provider, subject }: Readonly<{ provider: AuthenticationProvider; subject: string }>
) {
  const { proof } = yield* linkingBrowser(runtime).login(subject, { provider, scenario: "valid" });

  return proof;
});

const linkProvider = Effect.fn(function* (
  runtime: Miniflare,
  session: WebSession,
  target: Readonly<{ provider: AuthenticationProvider; subject: string }>
) {
  const proof = yield* verifiedLinkProof(runtime, target);

  return yield* postLink(runtime, session, { provider: target.provider, body: proof, origin });
});

const Count = Schema.Array(Schema.Struct({ count: Schema.Int }));

const countRows = Effect.fn(function* (storage: DurableObjectStorageHandle, query: string) {
  const [row] = yield* Schema.decodeUnknownEffect(Count)(yield* native(() => storage.exec(query)));

  if (row === undefined) return yield* Effect.die("Missing count row");

  return row.count;
});

const storages = Effect.fn(function* (runtime: Miniflare) {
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

  return { directory, store };
});

const linkEvidence = Effect.fn(function* (runtime: Miniflare) {
  const { directory, store } = yield* storages(runtime);

  return {
    credentials: yield* countRows(store, "SELECT count(*) AS count FROM provider_credentials"),
    recoveryCodes: yield* countRows(
      store,
      "SELECT count(*) AS count FROM backup_recovery_credentials"
    ),
    providerRoutes: yield* countRows(directory, "SELECT count(*) AS count FROM provider_routes"),
    recoveryRoutes: yield* countRows(directory, "SELECT count(*) AS count FROM recovery_routes"),
  };
});

const ageWebSessions = Effect.fn(function* (runtime: Miniflare) {
  const { store } = yield* storages(runtime);

  yield* native(() =>
    store.exec(
      "UPDATE web_sessions SET created_at_ms=created_at_ms-610000,fresh_until_ms=fresh_until_ms-610000,hard_expires_at_ms=hard_expires_at_ms-610000"
    )
  );
});

const nothingLinked = { credentials: 0, recoveryCodes: 0, providerRoutes: 0, recoveryRoutes: 0 };

const attemptStates = Effect.fn(function* (runtime: Miniflare) {
  const directory = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "Directory", { name: "directory-v1" })
  );

  const rows = yield* Schema.decodeUnknownEffect(
    Schema.Array(Schema.Struct({ state: Schema.String, bound: Schema.Int }))
  )(
    yield* native(() =>
      directory.exec(
        "SELECT a.state,p.user_id IS NOT NULL AS bound FROM provider_attempts a JOIN browser_pairings p ON p.id=a.pairing_id ORDER BY a.rowid"
      )
    )
  );

  return rows.map(({ state, bound }) => ({ state, bound: bound === 1 }));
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
        expect(yield* linkEvidence(runtime)).toEqual(nothingLinked);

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
  test.effect("refuses a link from a session past its freshness window and links nothing", () =>
    Effect.gen(function* () {
      const runtime = yield* (yield* nativeBrowserPlatform)();
      yield* signupOnWhatsApp(runtime, "CO.Stale");
      const session = yield* signInFromWhatsApp(runtime, "CO.Stale");
      const proof = yield* verifiedLinkProof(runtime, { provider: "google", subject: "stale" });
      yield* ageWebSessions(runtime);

      const refused = yield* postLink(runtime, session, {
        provider: "google",
        body: proof,
        origin,
      });

      expect(refused.status).toBe(403);
      expect(yield* native(() => refused.json())).toEqual({ status: "stale" });
      expect(yield* linkEvidence(runtime)).toEqual(nothingLinked);
      expect(yield* attemptStates(runtime)).toContainEqual({ state: "verified", bound: false });
    })
  );
  test.effect("refuses a link whose pairing verifier is wrong or absent and links nothing", () =>
    Effect.gen(function* () {
      const runtime = yield* (yield* nativeBrowserPlatform)();
      yield* signupOnWhatsApp(runtime, "CO.Verifier");
      const session = yield* signInFromWhatsApp(runtime, "CO.Verifier");
      const proof = yield* verifiedLinkProof(runtime, { provider: "google", subject: "verifier" });

      const wrong = yield* postLink(runtime, session, {
        provider: "google",
        body: { ...proof, privateVerifier: "A".repeat(proof.privateVerifier.length) },
        origin,
      });

      const absent = yield* postLink(runtime, session, {
        provider: "google",
        body: { pairingId: proof.pairingId },
        origin,
      });

      expect([wrong.status, absent.status]).toEqual([400, 400]);
      yield* native(() => Promise.all([wrong.arrayBuffer(), absent.arrayBuffer()]));
      expect(yield* linkEvidence(runtime)).toEqual(nothingLinked);
      expect(yield* attemptStates(runtime)).toContainEqual({ state: "verified", bound: false });
    })
  );
  test.effect(
    "refuses to sign in or create a User from a link attempt at the completion endpoint",
    () =>
      Effect.gen(function* () {
        const runtime = yield* (yield* nativeBrowserPlatform)();
        yield* signupOnWhatsApp(runtime, "CO.Complete");

        const proof = yield* verifiedLinkProof(runtime, {
          provider: "google",
          subject: "complete",
        });

        const before = yield* attemptStates(runtime);

        const refused = yield* browser(runtime).post("/web/providers/google/complete", proof);

        expect(refused.status).toBe(400);
        expect(refused.headers.get("set-cookie")).toBeNull();
        yield* native(() => refused.arrayBuffer());
        expect(yield* linkEvidence(runtime)).toEqual(nothingLinked);
        expect(yield* attemptStates(runtime)).toEqual(before);
      })
  );
  test.effect("refuses a cross-origin link request and links nothing", () =>
    Effect.gen(function* () {
      const runtime = yield* (yield* nativeBrowserPlatform)();
      yield* signupOnWhatsApp(runtime, "CO.Origin");
      const session = yield* signInFromWhatsApp(runtime, "CO.Origin");
      const proof = yield* verifiedLinkProof(runtime, { provider: "google", subject: "origin" });

      const refused = yield* postLink(runtime, session, {
        provider: "google",
        body: proof,
        origin: "https://attacker.example",
      });

      expect(refused.status).toBe(403);
      yield* native(() => refused.arrayBuffer());
      expect(yield* linkEvidence(runtime)).toEqual(nothingLinked);
      expect(yield* attemptStates(runtime)).toContainEqual({ state: "verified", bound: false });
    })
  );
  test.effect("links exactly one provider when two link requests for one User race", () =>
    Effect.gen(function* () {
      const runtime = yield* (yield* nativeBrowserPlatform)();
      yield* signupOnWhatsApp(runtime, "CO.Race");
      const session = yield* signInFromWhatsApp(runtime, "CO.Race");
      const google = yield* verifiedLinkProof(runtime, { provider: "google", subject: "race-g" });

      const microsoft = yield* verifiedLinkProof(runtime, {
        provider: "microsoft",
        subject: "race-m",
      });

      const responses = yield* Effect.all(
        [
          postLink(runtime, session, { provider: "google", body: google, origin }),
          postLink(runtime, session, { provider: "microsoft", body: microsoft, origin }),
        ],
        { concurrency: 2 }
      );

      const statuses = responses.map((response) => response.status).toSorted();
      const drained = responses.map((response) => response.arrayBuffer());
      yield* native(() => Promise.all(drained));

      expect(statuses).toEqual([200, 409]);

      expect(yield* linkEvidence(runtime)).toEqual({
        credentials: 1,
        recoveryCodes: 1,
        providerRoutes: 1,
        recoveryRoutes: 1,
      });
    })
  );
});
