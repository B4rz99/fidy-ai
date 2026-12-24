import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import type { Miniflare } from "miniflare";
import { expect } from "vitest";
import { StartedBrowserLoginPairing } from "~/browser-login/model.pure";
import { webSignupDisclosure } from "~/consent/operations";
import { browserOrigins, productionTopology } from "~/runtime/runtime-contract";
import { AppleFixtureCode, appleIdentityTokenUrl } from "~/directory/oidc-issuers.test-fixture";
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

const unavailableStatus = 503;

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

  return { pairing, proof, nonce, identityToken, completed };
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

const providerRoutes = Effect.fn(function* (runtime: Miniflare) {
  const directory = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "Directory", { name: "directory-v1" })
  );

  return yield* native(() => directory.exec("SELECT count(*) AS n FROM provider_routes"));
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

  const valid = yield* appleToken(runtime, attempt.nonce, appleUser("001234.refused"));
  const replaced = yield* completeApple(runtime, attempt.proof, valid);
  expect(replaced.status).toBe(invalidStatus);
  yield* drained(replaced);

  expect(yield* providerRoutes(runtime)).toEqual([{ n: 0 }]);

  const pending = yield* post(
    runtime,
    "/app/pairings/redeem",
    yield* Schema.encodeEffect(Schema.toCodecJson(StartedBrowserLoginPairing))(attempt.pairing)
  );

  expect(pending.status).toBe(202);
  yield* drained(pending);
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

const formCallback = Effect.fn(function* (
  runtime: Miniflare,
  form: Readonly<Record<string, string>>,
  cookie: string
) {
  const posted = yield* formPost({
    runtime,
    path: appleProviderPaths.callback,
    origin: appleOrigin,
    form,
    cookie: "",
  });

  expect(posted.status).toBe(redirectStatus);
  expect(posted.headers.get("set-cookie")).toBeNull();
  yield* drained(posted);
  const location = new URL(posted.headers.get("location") ?? "");
  expect(location.origin + location.pathname).toBe(api + appleProviderPaths.callback);
  expect([...location.searchParams.keys()].toSorted()).toEqual(["code", "state"]);

  return yield* native(() =>
    runtime.dispatchFetch(location.href, {
      headers: { "CF-Connecting-IP": "192.0.2.9", cookie },
      redirect: "manual",
    })
  );
});

const webAudience = "test-browser-client";

type Grant = Identity & Partial<Readonly<{ challenge: string }>>;

const appleCode = (authorization: URL, identity: Grant): string =>
  Schema.encodeSync(AppleFixtureCode)({
    nonce: authorization.searchParams.get("nonce") ?? "",
    challenge: authorization.searchParams.get("code_challenge") ?? "",
    redirectUri: authorization.searchParams.get("redirect_uri") ?? "",
    ...identity,
  });

type AppleForm = Readonly<{ state: string; code: string; user: string }>;

const appleForm = (authorization: URL, identity: Grant): AppleForm => ({
  state: authorization.searchParams.get("state") ?? "",
  code: appleCode(authorization, identity),
  user: JSON.stringify({ email: "private@example.test" }),
});

const signsUpOnTheWeb = Effect.fn(function* () {
  const runtime = yield* (yield* nativeBrowserPlatform)();
  const { post: browserPost, begin } = browser(runtime);
  const { proof, authorization, cookie } = yield* begin("apple");

  expect(authorization.origin + authorization.pathname).toBe(
    "https://appleid.apple.com/auth/authorize"
  );
  expect(authorization.searchParams.get("response_mode")).toBe("form_post");
  expect(authorization.searchParams.get("response_type")).toBe("code");
  expect(authorization.searchParams.get("scope")).toBe("openid email");
  expect(authorization.searchParams.get("redirect_uri")).toBe(api + appleProviderPaths.callback);
  expect(authorization.searchParams.get("code_challenge_method")).toBe("S256");
  expect(authorization.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/u);
  expect(cookie).toMatch(/^__Host-fidy_apple=[A-Za-z0-9_-]{43}$/u);

  const form = appleForm(authorization, {
    ...appleUser("001234.web-user"),
    audience: webAudience,
  });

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

const webRefusals = [
  ["the app bundle audience", { scenario: "valid", audience: appleAppAudience }],
  ["another nonce", { scenario: "nonce", audience: webAudience }],
  [
    "a code issued for another verifier",
    { scenario: "valid", audience: webAudience, challenge: "A".repeat(43) },
  ],
] as const;

const refusesOnTheWeb = Effect.fn(function* (identity: Omit<Grant, "subject">) {
  const runtime = yield* (yield* nativeBrowserPlatform)();
  const { post: browserPost, begin } = browser(runtime);
  const { proof, authorization, cookie } = yield* begin("apple");

  const returned = yield* formCallback(
    runtime,
    appleForm(authorization, { subject: "001234.web-refused", ...identity }),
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

  const returned = yield* formCallback(
    runtime,
    appleForm(authorization, { subject, scenario: "valid", audience: webAudience }),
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
    /^__Host-fidy_apple=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=600$/u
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

const keepsAppleSecretsOutOfDiagnostics = Effect.fn(function* () {
  const logs: Array<string> = [];
  const runtime = yield* (yield* nativeBrowserPlatform)("1000000000", logs);
  const { post: browserPost, begin } = browser(runtime);

  const { APPLE_PRIVATE_KEY } = yield* native(() =>
    runtime.getBindings<{ APPLE_PRIVATE_KEY: string }>("core")
  );

  const attempt = Effect.fn(function* (identity: Grant) {
    const { proof, authorization, cookie } = yield* begin("apple");
    const form = appleForm(authorization, identity);
    yield* drained(yield* formCallback(runtime, form, cookie));
    const status = yield* browserPost(appleProviderPaths.status, proof);
    const secrets = [form.state, form.code, cookie.split("=")[1] ?? "", identity.subject];

    return { status: yield* native(() => status.json()), secrets };
  });

  const identity = { scenario: "valid", audience: webAudience };
  const verified = yield* attempt({ ...identity, subject: "001234.private-verified" });

  const refused = yield* attempt({
    ...identity,
    subject: "001234.private-refused",
    challenge: "A".repeat(43),
  });

  expect(verified.status).toEqual({ status: "verified" });
  expect(refused.status).toEqual({ status: "rejected" });
  const diagnostics = logs.join("\n");
  expect(diagnostics).toContain("token_invalid_grant");
  const keyBody = APPLE_PRIVATE_KEY.split("\n")[1] ?? "";
  expect(keyBody).not.toBe("");

  for (const secret of [keyBody, ...verified.secrets, ...refused.secrets]) {
    expect(diagnostics).not.toContain(secret);
  }
});

const statusOf = Effect.fn(function* (runtime: Miniflare, proof: typeof ProviderBrowserProof.Type) {
  const status = yield* browser(runtime).post(appleProviderPaths.status, proof);

  return yield* native(() => status.json());
});

const refusesMalformedForms = Effect.fn(function* () {
  const runtime = yield* (yield* nativeBrowserPlatform)();
  const { proof, authorization, cookie } = yield* browser(runtime).begin("apple");

  const form = appleForm(authorization, {
    ...appleUser("001234.malformed"),
    audience: webAudience,
  });

  const send = (contentType: string, body: string): Effect.Effect<Response> =>
    native(() =>
      runtime.dispatchFetch(api + appleProviderPaths.callback, {
        method: "POST",
        headers: {
          origin: appleOrigin,
          "content-type": contentType,
          "CF-Connecting-IP": "192.0.2.9",
        },
        body,
        redirect: "manual",
      })
    );

  const urlEncoded = "application/x-www-form-urlencoded";
  const encoded = new URLSearchParams(form).toString();
  const wrongType = yield* send("application/json", encoded);
  const oversized = yield* send(urlEncoded, `${encoded}&padding=${"a".repeat(12_288)}`);
  expect([wrongType.status, oversized.status]).toEqual([invalidStatus, invalidStatus]);
  yield* drained(wrongType);
  yield* drained(oversized);

  const follow = Effect.fn(function* (body: string) {
    const posted = yield* send(urlEncoded, body);
    yield* drained(posted);

    const returned = yield* native(() =>
      runtime.dispatchFetch(posted.headers.get("location") ?? "", {
        headers: { "CF-Connecting-IP": "192.0.2.9", cookie },
        redirect: "manual",
      })
    );

    yield* drained(returned);
  });

  yield* follow(`${encoded}&state=${form.state}`);
  expect(yield* statusOf(runtime, proof)).toEqual({ status: "pending" });

  yield* follow(`${encoded}&code=another`);
  expect(yield* statusOf(runtime, proof)).toEqual({ status: "rejected" });
  expect(yield* providerRoutes(runtime)).toEqual([{ n: 0 }]);
});

const bindsNativeCompletionToItsPairing = Effect.fn(function* () {
  const runtime = yield* (yield* nativeBrowserPlatform)();
  const { proof, nonce } = yield* startApple(runtime, "signup");
  const stranger = yield* pairings(runtime).pair;
  const identityToken = yield* appleToken(runtime, nonce, appleUser("001234.bound"));

  const crossed = yield* completeApple(
    runtime,
    { ...proof, privateVerifier: stranger.proof.privateVerifier },
    identityToken
  );

  expect(crossed.status).toBe(invalidStatus);
  yield* drained(crossed);

  const fromBrowser = yield* Effect.forEach(
    [{ origin: browserOrigins.production }, { cookie: "__Host-fidy_session=x" }],
    (carrier) =>
      native(() =>
        runtime.dispatchFetch(api + appleAppProviderPaths.complete, {
          method: "POST",
          headers: { ...appHeaders, ...carrier },
          body: JSON.stringify({ ...proof, identityToken }),
        })
      ).pipe(Effect.tap(drained))
  );

  expect(fromBrowser.map(({ status }) => status)).toEqual([forbiddenStatus, forbiddenStatus]);
  expect(yield* providerRoutes(runtime)).toEqual([{ n: 0 }]);

  const raced = yield* Effect.all(
    [completeApple(runtime, proof, identityToken), completeApple(runtime, proof, identityToken)],
    { concurrency: 2 }
  );

  yield* Effect.forEach(raced, drained);
  const settled = yield* completeApple(runtime, proof, identityToken);
  expect(settled.status).toBe(okStatus);
  yield* drained(settled);
  expect(yield* providerRoutes(runtime)).toEqual([{ n: 1 }]);
});

const refusesExpiredNativeAttempts = Effect.fn(function* () {
  const runtime = yield* (yield* nativeBrowserPlatform)();
  const { proof, nonce } = yield* startApple(runtime, "signup");
  const identityToken = yield* appleToken(runtime, nonce, appleUser("001234.expired"));

  const directory = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "Directory", { name: "directory-v1" })
  );

  yield* native(() => directory.exec("UPDATE provider_attempts SET expires_at_ms=1"));
  const expired = yield* completeApple(runtime, proof, identityToken);
  expect(expired.status).toBe(invalidStatus);
  yield* drained(expired);
  expect(yield* providerRoutes(runtime)).toEqual([{ n: 0 }]);
});

const keepsNativeLoginWithoutWebCredentials = Effect.fn(function* () {
  const runtime = yield* (yield* nativeBrowserPlatform)("1000000000", [], {
    APPLE_PRIVATE_KEY: "",
  });

  const { post: browserPost, pair } = browser(runtime);
  const web = yield* browserPost(appleProviderPaths.start, { ...(yield* pair), intent: "login" });
  expect(web.status).toBe(unavailableStatus);
  yield* drained(web);

  const callback = yield* formPost({
    runtime,
    path: appleProviderPaths.callback,
    origin: appleOrigin,
    form: { state: "A".repeat(43), code: "c0de" },
    cookie: "",
  });

  expect(callback.status).toBe(invalidStatus);
  yield* drained(callback);

  const signup = yield* signIn(runtime, "signup", appleUser("001234.native-only"));
  expect(yield* native(() => signup.completed.json())).toMatchObject({ status: "created" });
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

  it.effect(
    "signs the web up through Apple's form post, bound to the browser that started",
    signsUpOnTheWeb
  );

  it.effect("confines the web PKCE verifier to a SameSite=Lax cookie", startedWebCookie);

  it.effect.each(webRefusals)(
    "refuses an Apple web callback carrying %s before any User or session exists",
    ([, identity]) => refusesOnTheWeb(identity)
  );

  it.effect(
    "logs a User who signed up with Apple on iPhone in on the web with Apple",
    logsInOnTheWebAfterSigningUpOnIphone
  );

  it.effect(
    "refuses Apple's origin on every route but its callback, and any other cross-site origin on the callback",
    refusesOtherCrossSiteOrigins
  );

  it.effect(
    "keeps the configured Apple private key and protocol proofs out of exported diagnostics",
    keepsAppleSecretsOutOfDiagnostics
  );

  it.effect(
    "refuses oversized, mistyped and duplicated Apple form posts without creating a User",
    refusesMalformedForms
  );

  it.effect(
    "completes a native attempt only for its own pairing, off the browser, and once under a race",
    bindsNativeCompletionToItsPairing
  );

  it.effect("refuses an expired native attempt", refusesExpiredNativeAttempts);

  it.effect(
    "refuses Apple on the web without its private key while native login keeps working",
    keepsNativeLoginWithoutWebCredentials
  );
});
