import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import type { Miniflare } from "miniflare";
import { expect } from "vitest";
import { StartedBrowserLoginPairing } from "~/browser-login/model.pure";
import { webSignupDisclosure } from "~/consent/operations";
import { productionTopology } from "~/runtime/runtime-contract";
import {
  appFixtureUsers,
  linkFixtureProviders,
  prepareFixtureUser,
} from "~/web-session/app-login.test-fixture";
import { appleIdentityTokenUrl } from "~/directory/oidc-issuers.test-fixture";
import { browser, loginOnlyBrowser } from "~/test-support/browser-bootstrap.test-fixture";
import { appPairings, drained } from "./app-pairing.test-fixture";
import { native, nativeBrowserPlatform } from "~/test-support/user-store.test-fixture";
import {
  type ProviderBrowserProof,
  appleAppAudience,
  appleAppProviderPaths,
  appleProviderPaths,
} from "./declarations";

const api = `https://${productionTopology.ingress.hostname}`;

const okStatus = 200;

const invalidStatus = 400;

const redirectStatus = 303;

const forbiddenStatus = 403;

type Response = Awaited<ReturnType<Miniflare["dispatchFetch"]>>;

const appHeaders = { "content-type": "application/json", "CF-Connecting-IP": "192.0.2.9" };

const post = (runtime: Miniflare, path: string, body: unknown): Effect.Effect<Response> =>
  native(() =>
    runtime.dispatchFetch(api + path, {
      method: "POST",
      headers: appHeaders,
      body: JSON.stringify(body),
      redirect: "manual",
    })
  );

type Identity = Readonly<{ subject: string; scenario: string; audience: string }>;

const appleUser = (subject: string, scenario = "valid"): Identity => ({
  subject,
  scenario,
  audience: appleAppAudience,
});

const appleToken = Effect.fn(function* (
  runtime: Miniflare,
  nonce: string,
  { subject, scenario, audience }: Identity
) {
  const { FIXTURE_PROVIDER } = yield* native(() =>
    runtime.getBindings<{ FIXTURE_PROVIDER: Fetcher }>("core")
  );

  const minted = yield* native(() =>
    FIXTURE_PROVIDER.fetch(appleIdentityTokenUrl, {
      method: "POST",
      body: JSON.stringify({ nonce, subject, audience, scenario }),
    })
  );

  return yield* native(() => minted.text());
});

const pairings = (runtime: Miniflare): ReturnType<typeof appPairings> =>
  appPairings((path, body) => post(runtime, path, body));

type Intent = "signup" | "login";

const startApple = Effect.fn(function* (runtime: Miniflare, intent: Intent) {
  const { pairing, proof } = yield* pairings(runtime).pair;

  const started = yield* post(
    runtime,
    appleAppProviderPaths.start,
    intent === "signup"
      ? { ...proof, intent, consentRevision: webSignupDisclosure().revision }
      : { ...proof, intent }
  );

  expect(started.status).toBe(okStatus);
  expect(started.headers.get("set-cookie")).toBeNull();

  const { nonce } = yield* Schema.decodeUnknownEffect(Schema.Struct({ nonce: Schema.String }))(
    yield* native(() => started.json())
  );

  return { pairing, proof, nonce };
});

const completeApple = (
  runtime: Miniflare,
  proof: typeof ProviderBrowserProof.Type,
  identityToken: string
): Effect.Effect<Response> =>
  post(runtime, appleAppProviderPaths.complete, { ...proof, identityToken });

const userOf = Effect.fn(function* (runtime: Miniflare, pairing: StartedBrowserLoginPairing) {
  const { session } = yield* pairings(runtime).redeem(pairing);

  const user = yield* native(() =>
    runtime.dispatchFetch(api + "/user", {
      headers: { ...appHeaders, authorization: "Bearer " + Redacted.value(session) },
    })
  );

  expect(user.status).toBe(okStatus);

  return (yield* Schema.decodeUnknownEffect(
    Schema.Struct({ data: Schema.Struct({ id: Schema.String }) })
  )(yield* native(() => user.json()))).data.id;
});

const signIn = Effect.fn(function* (runtime: Miniflare, intent: Intent, identity: Identity) {
  const { pairing, proof, nonce } = yield* startApple(runtime, intent);
  const identityToken = yield* appleToken(runtime, nonce, identity);
  const completed = yield* completeApple(runtime, proof, identityToken);

  return { pairing, proof, identityToken, completed };
});

const signsUpAndInNatively = Effect.fn(function* () {
  const runtime = yield* (yield* nativeBrowserPlatform)();
  const identity = appleUser("001234.apple-user", "privateRelay");

  const signup = yield* signIn(runtime, "signup", identity);
  expect(signup.completed.status).toBe(okStatus);
  expect(yield* native(() => signup.completed.json())).toMatchObject({ status: "created" });

  const retried = yield* completeApple(runtime, signup.proof, signup.identityToken);
  expect(retried.status).toBe(okStatus);
  yield* drained(retried);
  const created = yield* userOf(runtime, signup.pairing);

  const store = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "UserStore", { name: created })
  );

  expect(
    yield* native(() => store.exec("SELECT issuer,subject,contact_email FROM provider_credentials"))
  ).toEqual([
    {
      issuer: "https://appleid.apple.com",
      subject: identity.subject,
      contact_email: "x7k2m9q4@privaterelay.appleid.com",
    },
  ]);

  const login = yield* signIn(runtime, "login", appleUser(identity.subject));
  expect(yield* native(() => login.completed.json())).toEqual({ status: "approved" });
  expect(yield* userOf(runtime, login.pairing)).toBe(created);
});

const refusedScenarios = [
  "signature",
  "audience",
  "nonce",
  "issuer",
  "expiry",
  "future",
  "emptySubject",
] as const;

const refusesNatively = Effect.fn(function* (scenario: (typeof refusedScenarios)[number]) {
  const runtime = yield* (yield* nativeBrowserPlatform)();
  const attempt = yield* signIn(runtime, "signup", appleUser("001234.refused", scenario));

  expect(attempt.completed.status).toBe(invalidStatus);
  yield* drained(attempt.completed);

  const valid = yield* appleToken(runtime, "unused", appleUser("001234.refused"));
  const replaced = yield* completeApple(runtime, attempt.proof, valid);
  expect(replaced.status).toBe(invalidStatus);
  yield* drained(replaced);

  const directory = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "Directory", { name: "directory-v1" })
  );

  expect(yield* native(() => directory.exec("SELECT count(*) AS n FROM provider_routes"))).toEqual([
    { n: 0 },
  ]);

  const pending = yield* post(
    runtime,
    "/app/pairings/redeem",
    yield* Schema.encodeEffect(Schema.toCodecJson(StartedBrowserLoginPairing))(attempt.pairing)
  );

  expect(pending.status).toBe(202);
  yield* drained(pending);
});

const signsFixtureIn = Effect.fn(function* () {
  const runtime = yield* (yield* nativeBrowserPlatform)();
  yield* prepareFixtureUser(runtime, appFixtureUsers.alice);
  yield* linkFixtureProviders(runtime, appFixtureUsers.alice);

  const login = yield* signIn(runtime, "login", appleUser(appFixtureUsers.alice.subject));
  expect(yield* native(() => login.completed.json())).toEqual({ status: "approved" });
  expect(yield* userOf(runtime, login.pairing)).toBe(appFixtureUsers.alice.userId);
});

const appleOrigin = "https://appleid.apple.com";

const formPost = ({
  runtime,
  path,
  origin,
  form,
  cookie,
}: Readonly<{
  runtime: Miniflare;
  path: string;
  origin: string;
  form: Readonly<Record<string, string>>;
  cookie: string;
}>): Effect.Effect<Response> =>
  native(() =>
    runtime.dispatchFetch(api + path, {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/x-www-form-urlencoded",
        "CF-Connecting-IP": "192.0.2.9",
        cookie,
      },
      body: new URLSearchParams(form).toString(),
      redirect: "manual",
    })
  );

const providerRoutes = Effect.fn(function* (runtime: Miniflare) {
  const directory = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "Directory", { name: "directory-v1" })
  );

  return yield* native(() => directory.exec("SELECT count(*) AS n FROM provider_routes"));
});

const formCallback = (
  runtime: Miniflare,
  form: Readonly<Record<string, string>>,
  cookie: string
): Effect.Effect<Response> =>
  formPost({ runtime, path: appleProviderPaths.callback, origin: appleOrigin, form, cookie });

const signsUpOnTheWeb = Effect.fn(function* () {
  const runtime = yield* (yield* nativeBrowserPlatform)();
  const { post: browserPost, begin } = browser(runtime);
  const { proof, authorization, cookie } = yield* begin("apple");

  expect(authorization.origin + authorization.pathname).toBe(
    "https://appleid.apple.com/auth/authorize"
  );
  expect(authorization.searchParams.get("response_mode")).toBe("form_post");
  expect(authorization.searchParams.get("response_type")).toBe("code id_token");
  expect(authorization.searchParams.get("scope")).toBe("email");
  expect(authorization.searchParams.get("redirect_uri")).toBe(api + appleProviderPaths.callback);
  expect(authorization.searchParams.has("code_challenge")).toBe(false);
  expect(cookie).toMatch(/^__Host-fidy_apple=[A-Za-z0-9_-]{43}$/u);

  const state = authorization.searchParams.get("state") ?? "";

  const idToken = yield* appleToken(runtime, authorization.searchParams.get("nonce") ?? "", {
    ...appleUser("001234.web-user"),
    audience: "test-browser-client",
  });

  const form = { state, code: "c0de", id_token: idToken };
  const foreign = yield* formCallback(runtime, form, "");
  expect(foreign.status).toBe(redirectStatus);
  yield* drained(foreign);

  const pending = yield* browserPost(appleProviderPaths.status, proof);
  expect(yield* native(() => pending.json())).toEqual({ status: "pending" });

  const returned = yield* formCallback(runtime, form, cookie);
  expect(returned.status).toBe(redirectStatus);
  expect(returned.headers.get("location")).toBe("https://app.fidyapp.com/auth/apple-return");
  expect(returned.headers.get("set-cookie") ?? "").not.toContain("__Host-fidy_session");
  yield* drained(returned);

  const status = yield* browserPost(appleProviderPaths.status, proof);
  expect(yield* native(() => status.json())).toEqual({ status: "verified" });

  const completed = yield* browserPost(appleProviderPaths.complete, proof);
  expect(yield* native(() => completed.json())).toMatchObject({ status: "created" });

  const replayed = yield* formCallback(runtime, form, cookie);
  expect(replayed.status).toBe(redirectStatus);
  yield* drained(replayed);

  expect(yield* providerRoutes(runtime)).toEqual([{ n: 1 }]);
});

const webAudience = "test-browser-client";

const webRefusals = [
  ["a bad signature", { scenario: "signature", audience: webAudience }],
  ["the app bundle audience", { scenario: "valid", audience: appleAppAudience }],
  ["another nonce", { scenario: "nonce", audience: webAudience }],
] as const;

const refusesOnTheWeb = Effect.fn(function* (
  _: string,
  { scenario, audience }: (typeof webRefusals)[number][1]
) {
  const runtime = yield* (yield* nativeBrowserPlatform)();
  const { post: browserPost, begin } = browser(runtime);
  const { proof, authorization, cookie } = yield* begin("apple");

  const idToken = yield* appleToken(runtime, authorization.searchParams.get("nonce") ?? "", {
    subject: "001234.web-refused",
    scenario,
    audience,
  });

  const returned = yield* formCallback(
    runtime,
    { state: authorization.searchParams.get("state") ?? "", code: "c0de", id_token: idToken },
    cookie
  );

  expect(returned.status).toBe(redirectStatus);
  yield* drained(returned);

  const status = yield* browserPost(appleProviderPaths.status, proof);
  expect(yield* native(() => status.json())).toEqual({ status: "rejected" });

  const completed = yield* browserPost(appleProviderPaths.complete, proof);
  expect(completed.status).toBe(invalidStatus);
  yield* drained(completed);

  expect(yield* providerRoutes(runtime)).toEqual([{ n: 0 }]);
});

const logsInOnTheWebAfterSigningUpOnIphone = Effect.fn(function* () {
  const runtime = yield* (yield* nativeBrowserPlatform)();
  const subject = "001234.iphone-then-web";
  const signup = yield* signIn(runtime, "signup", appleUser(subject));
  expect(yield* native(() => signup.completed.json())).toMatchObject({ status: "created" });

  const { post: browserPost, begin } = loginOnlyBrowser(runtime);
  const { proof, authorization, cookie } = yield* begin("apple");

  const idToken = yield* appleToken(runtime, authorization.searchParams.get("nonce") ?? "", {
    subject,
    scenario: "valid",
    audience: webAudience,
  });

  const returned = yield* formCallback(
    runtime,
    { state: authorization.searchParams.get("state") ?? "", code: "c0de", id_token: idToken },
    cookie
  );

  expect(returned.status).toBe(redirectStatus);
  yield* drained(returned);

  const completed = yield* browserPost(appleProviderPaths.complete, proof);
  expect(yield* native(() => completed.json())).toEqual({ status: "approved" });
  expect(yield* providerRoutes(runtime)).toEqual([{ n: 1 }]);
});

const startedWebCookie = Effect.fn(function* () {
  const runtime = yield* (yield* nativeBrowserPlatform)();
  const { post: browserPost, pair } = browser(runtime);
  const proof = yield* pair;

  const started = yield* browserPost(appleProviderPaths.start, {
    ...proof,
    intent: "login",
  });

  expect(started.status).toBe(okStatus);
  expect(started.headers.get("set-cookie")).toMatch(
    /^__Host-fidy_apple=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; Secure; SameSite=None; Max-Age=600$/u
  );
  yield* drained(started);
});

const refusesOtherCrossSiteOrigins = Effect.fn(function* () {
  const runtime = yield* (yield* nativeBrowserPlatform)();
  const { begin } = browser(runtime);
  const { proof, authorization, cookie } = yield* begin("apple");
  const form = { state: authorization.searchParams.get("state") ?? "", code: "c0de" };

  const foreignCallback = yield* formPost({
    runtime,
    path: appleProviderPaths.callback,
    origin: "https://attacker.example",
    form,
    cookie,
  });

  expect(foreignCallback.status).toBe(forbiddenStatus);
  yield* drained(foreignCallback);

  const appleElsewhere = yield* Effect.forEach(
    [appleProviderPaths.start, appleProviderPaths.status, appleProviderPaths.complete],
    (path) =>
      formPost({ runtime, path, origin: appleOrigin, form: proof, cookie }).pipe(
        Effect.tap(drained)
      )
  );

  expect(appleElsewhere.map((response) => response.status)).toEqual([
    forbiddenStatus,
    forbiddenStatus,
    forbiddenStatus,
  ]);
});

it.layer(NodeFileSystem.layer, { excludeTestServices: true })("Sign in with Apple", (it) => {
  it.effect(
    "signs the app up and in with an Apple identity token bound by issuer and subject, accepting a private relay address",
    signsUpAndInNatively
  );

  it.effect.each(refusedScenarios)(
    "refuses an Apple identity token with a wrong %s before any User or session exists",
    refusesNatively
  );

  it.effect("signs a provider-linked fixture User in with Apple", signsFixtureIn);

  it.effect(
    "signs the web up through Apple's form post, bound to the browser that started",
    signsUpOnTheWeb
  );

  it.effect(
    "sends the web browser-binding cookie on Apple's cross-site form post",
    startedWebCookie
  );

  it.effect.each(webRefusals)(
    "refuses an Apple web callback carrying %s before any User or session exists",
    ([name, identity]) => refusesOnTheWeb(name, identity)
  );

  it.effect(
    "logs a User who signed up with Apple on iPhone in on the web with Apple",
    logsInOnTheWebAfterSigningUpOnIphone
  );

  it.effect(
    "refuses Apple's origin on every route but its callback, and any other cross-site origin on the callback",
    refusesOtherCrossSiteOrigins
  );
});
