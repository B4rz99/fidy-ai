import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Option, Redacted, Schema } from "effect";
import type { Miniflare } from "miniflare";
import { afterAll, beforeAll, expect } from "vitest";
import { StartedBrowserLoginPairing } from "~/browser-login/model.pure";
import { AuthenticatedAppPairing } from "~/browser-login/declarations";
import {
  type AuthenticationProvider,
  ProviderBrowserProof,
  type StartAppProviderAuthentication,
  appProviderPaths,
  appProviderReturn,
  appProviderReturnParameter,
} from "./declarations";
import { webSignupDisclosure } from "~/consent/operations";
import { freshBrowserSource } from "~/test-support/browser-bootstrap.test-fixture";
import { browserOrigins, productionTopology } from "~/runtime/runtime-contract";
import {
  type AppFixtureUser,
  freshFixtureUser,
  linkFixtureProviders,
  prepareFixtureUser,
} from "~/web-session/app-login.test-fixture";
import {
  closeSharedNativeRuntimes,
  native,
  nativeBrowserPlatform,
  sharedNativeRuntime,
  warmSharedNativeRuntime,
} from "~/test-support/user-store.test-fixture";

const sharedRuntime = nativeBrowserPlatform.pipe(
  sharedNativeRuntime,
  Effect.map(({ runtime }): AppRuntime => ({ miniflare: runtime, source: freshBrowserSource() }))
);

const api = `https://${productionTopology.ingress.hostname}`;

const okStatus = 200;

const invalidStatus = 400;

const forbiddenStatus = 403;

const redirectStatus = 303;

type Response = Awaited<ReturnType<Miniflare["dispatchFetch"]>>;

type AppRuntime = Readonly<{ miniflare: Miniflare; source: string }>;

type Sent = Readonly<{
  method: "GET" | "POST";
  body: Option.Option<unknown>;
  headers: Readonly<Record<string, string>>;
}>;

const send = (
  runtime: AppRuntime,
  path: string,
  { method, body, headers }: Sent
): Effect.Effect<Response> =>
  native(() =>
    runtime.miniflare.dispatchFetch(api + path, {
      method,
      headers: {
        "content-type": "application/json",
        "CF-Connecting-IP": runtime.source,
        ...headers,
      },
      body: body.pipe(
        Option.map((value) => JSON.stringify(value)),
        Option.getOrUndefined
      ),
      redirect: "manual",
    })
  );

const noHeaders: Readonly<Record<string, string>> = {};

const post = (
  runtime: AppRuntime,
  path: string,
  body: Option.Option<unknown> = Option.none()
): Effect.Effect<Response> => send(runtime, path, { method: "POST", body, headers: noHeaders });

const get = (
  runtime: AppRuntime,
  path: string,
  headers: Readonly<Record<string, string>> = noHeaders
): Effect.Effect<Response> => send(runtime, path, { method: "GET", body: Option.none(), headers });

const json = Effect.fn(function* <A>(response: Response, schema: Schema.Codec<A, unknown>) {
  return yield* Schema.decodeUnknownEffect(schema)(yield* native(() => response.json()));
});

const drained = (response: Response): Effect.Effect<ArrayBuffer> =>
  native(() => response.arrayBuffer());

const appPairing = Effect.fn(function* (runtime: AppRuntime) {
  const started = yield* post(runtime, "/app/pairings");
  expect(started.status).toBe(okStatus);
  const pairing = yield* json(started, Schema.toCodecJson(StartedBrowserLoginPairing));

  return {
    pairing,
    proof: yield* Schema.decodeUnknownEffect(ProviderBrowserProof)(
      yield* Schema.encodeEffect(Schema.toCodecJson(StartedBrowserLoginPairing))(pairing)
    ),
  };
});

const Ticket = Schema.Struct({ ticket: Schema.String });

type Intent = "signup" | "login";

const startBody = (
  proof: typeof ProviderBrowserProof.Type,
  intent: Intent
): StartAppProviderAuthentication =>
  intent === "signup"
    ? { ...proof, intent, consentRevision: webSignupDisclosure().revision }
    : { ...proof, intent };

const authorizeUrl = (provider: AuthenticationProvider, ticket: string): string =>
  `${appProviderPaths[provider].authorize}?ticket=${ticket}`;

const pkceCookie = (response: Response): string =>
  (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

const callbackUrl = (
  provider: AuthenticationProvider,
  authorization: URL,
  subject: string
): string => {
  const callback = new URL(`/providers/${provider}/callback`, api);
  callback.search = new URLSearchParams({
    state: authorization.searchParams.get("state") ?? "",
    code: `${authorization.searchParams.get("nonce") ?? ""}.${subject}.valid`,
  }).toString();

  return callback.href;
};

const returnFrom = (
  runtime: AppRuntime,
  callback: string,
  headers: Readonly<Record<string, string>>
): Effect.Effect<Response> =>
  native(() => runtime.miniflare.dispatchFetch(callback, { headers, redirect: "manual" }));

const startTicket = Effect.fn(function* (
  runtime: AppRuntime,
  provider: AuthenticationProvider,
  intent: Intent
) {
  const { pairing, proof } = yield* appPairing(runtime);

  const started = yield* post(
    runtime,
    appProviderPaths[provider].start,
    Option.some(startBody(proof, intent))
  );

  expect(started.status).toBe(okStatus);
  expect(started.headers.get("set-cookie")).toBeNull();
  const { ticket } = yield* json(started, Ticket);

  return { pairing, proof, ticket };
});

const statusOf = Effect.fn(function* (
  runtime: AppRuntime,
  provider: AuthenticationProvider,
  proof: typeof ProviderBrowserProof.Type
) {
  const response = yield* post(runtime, appProviderPaths[provider].status, Option.some(proof));

  return { code: response.status, body: yield* native(() => response.text()) };
});

const pendingRedemption = Effect.fn(function* (
  runtime: AppRuntime,
  pairing: StartedBrowserLoginPairing
) {
  const redeemed = yield* post(
    runtime,
    "/app/pairings/redeem",
    Option.some(yield* Schema.encodeEffect(Schema.toCodecJson(StartedBrowserLoginPairing))(pairing))
  );

  expect(redeemed.status).toBe(202);
  expect(redeemed.headers.get("set-cookie")).toBeNull();
  yield* drained(redeemed);
});

const signIn = Effect.fn(function* (
  runtime: AppRuntime,
  {
    provider,
    subject,
    intent,
  }: Readonly<{
    provider: AuthenticationProvider;
    subject: string;
    intent: Intent;
  }>
) {
  const { pairing, proof, ticket } = yield* startTicket(runtime, provider, intent);

  const authorized = yield* get(runtime, authorizeUrl(provider, ticket));
  expect(authorized.status).toBe(redirectStatus);
  yield* drained(authorized);
  const authorization = new URL(authorized.headers.get("location") ?? "");
  const cookie = pkceCookie(authorized);

  expect(cookie).toMatch(new RegExp(`^__Host-fidy_${provider}=[A-Za-z0-9_-]{43}$`, "u"));
  expect(authorization.searchParams.get("code_challenge_method")).toBe("S256");

  const replayed = yield* get(runtime, authorizeUrl(provider, ticket));
  expect(replayed.status).toBe(redirectStatus);
  expect(replayed.headers.get("location")).toBe(appProviderReturn);
  expect(replayed.headers.get("set-cookie")).toBeNull();
  yield* drained(replayed);

  const returned = yield* returnFrom(runtime, callbackUrl(provider, authorization, subject), {
    cookie,
  });

  expect(returned.status).toBe(redirectStatus);
  expect(returned.headers.get("set-cookie") ?? "").not.toContain("__Host-fidy_session");
  yield* drained(returned);
  const returnLocation = new URL(returned.headers.get("location") ?? "");
  const returnProof = returnLocation.searchParams.get(appProviderReturnParameter) ?? "";

  expect(`${returnLocation.protocol}//${returnLocation.host}${returnLocation.pathname}`).toBe(
    appProviderReturn
  );
  expect(returnProof).toMatch(/^[A-Za-z0-9_-]{43}$/u);

  const status = yield* post(runtime, appProviderPaths[provider].status, Option.some(proof));
  expect(yield* native(() => status.json())).toEqual({ status: "verified" });

  return { pairing, proof: { ...proof, returnProof } };
});

const redeem = Effect.fn(function* (runtime: AppRuntime, pairing: StartedBrowserLoginPairing) {
  const redeemed = yield* post(
    runtime,
    "/app/pairings/redeem",
    Option.some(yield* Schema.encodeEffect(Schema.toCodecJson(StartedBrowserLoginPairing))(pairing))
  );

  expect(redeemed.status).toBe(okStatus);
  expect(redeemed.headers.get("set-cookie")).toBeNull();

  return yield* json(redeemed, Schema.toCodecJson(AuthenticatedAppPairing));
});

const providers = ["google", "microsoft"] as const;

type CompletionProof = typeof ProviderBrowserProof.Type & Readonly<{ returnProof: string }>;

const complete = Effect.fn(function* (
  runtime: AppRuntime,
  provider: AuthenticationProvider,
  proof: CompletionProof
) {
  const completed = yield* post(runtime, appProviderPaths[provider].complete, Option.some(proof));

  return yield* native(() => completed.json());
});

const signsUpAndIn = Effect.fn(function* (provider: AuthenticationProvider) {
  const runtime = yield* sharedRuntime;

  const signup = yield* signIn(runtime, { provider, subject: "app-user", intent: "signup" });

  expect(yield* complete(runtime, provider, signup.proof)).toMatchObject({ status: "created" });

  const first = yield* redeem(runtime, signup.pairing);

  const user = yield* get(runtime, "/user", {
    authorization: "Bearer " + Redacted.value(first.session),
  });

  expect(user.status).toBe(okStatus);

  const { data } = yield* json(user, Schema.Struct({ data: Schema.Struct({ id: Schema.String }) }));

  const store = yield* native(() =>
    runtime.miniflare.unsafeGetDurableObjectStorage("core", "UserStore", { name: data.id })
  );

  expect(
    yield* native(() =>
      store.exec(
        "SELECT substr(disclosure_message_id,1,4) AS disclosure,substr(decision_message_id,1,4) AS decision FROM consent_history"
      )
    )
  ).toEqual([{ disclosure: "app:", decision: "app:" }]);

  const login = yield* signIn(runtime, { provider, subject: "app-user", intent: "login" });

  expect(yield* complete(runtime, provider, login.proof)).toEqual({ status: "approved" });
  yield* redeem(runtime, login.pairing);
});

const signsFixtureIn = Effect.fn(function* (
  runtime: AppRuntime,
  fixtureUser: AppFixtureUser,
  provider: AuthenticationProvider
) {
  const login = yield* signIn(runtime, {
    provider,
    subject: fixtureUser.subject,
    intent: "login",
  });

  expect(yield* complete(runtime, provider, login.proof)).toEqual({ status: "approved" });
  yield* redeem(runtime, login.pairing);
});

const refused = Effect.fn(function* (status: number, sent: Effect.Effect<Response>) {
  const response = yield* sent;

  expect(response.status).toBe(status);
  yield* drained(response);
});

const keepsCarriersApart = Effect.fn(function* () {
  const runtime = yield* sharedRuntime;

  const app = yield* signIn(runtime, { provider: "google", subject: "separate", intent: "signup" });

  const browser = { origin: browserOrigins.production };

  yield* Effect.forEach(
    ["/web/providers/google/status", "/web/providers/google/complete"],
    (path) =>
      refused(
        invalidStatus,
        send(runtime, path, { method: "POST", body: Option.some(app.proof), headers: browser })
      ),
    { discard: true }
  );

  const { proof } = yield* appPairing(runtime);

  yield* Effect.forEach(
    [browser, { cookie: "__Host-fidy_session=x" }],
    (headers) =>
      refused(
        forbiddenStatus,
        send(runtime, appProviderPaths.google.start, {
          method: "POST",
          body: Option.some(startBody(proof, "login")),
          headers,
        })
      ),
    { discard: true }
  );

  yield* Effect.forEach(
    [
      { ...proof, intent: "link" },
      { ...proof, intent: "signup", consentRevision: "outdated" },
    ],
    (body) =>
      refused(invalidStatus, post(runtime, appProviderPaths.google.start, Option.some(body))),
    { discard: true }
  );

  const forged = yield* get(runtime, authorizeUrl("google", "a".repeat(43)));

  expect(forged.status).toBe(redirectStatus);
  expect(forged.headers.get("set-cookie")).toBeNull();
  yield* drained(forged);
});

const refusesRelayedTickets = Effect.fn(function* () {
  const runtime = yield* sharedRuntime;

  const relayed = yield* signIn(runtime, {
    provider: "google",
    subject: "relayed",
    intent: "signup",
  });

  const { returnProof, ...withoutReturn } = relayed.proof;

  yield* Effect.forEach(
    [withoutReturn, { ...withoutReturn, returnProof: "b".repeat(43) }],
    (body) =>
      refused(invalidStatus, post(runtime, appProviderPaths.google.complete, Option.some(body))),
    { discard: true }
  );

  expect(yield* complete(runtime, "google", { ...withoutReturn, returnProof })).toMatchObject({
    status: "created",
  });
});

const refusesSubstitutedTickets = Effect.fn(function* () {
  const runtime = yield* sharedRuntime;
  const { proof, ticket } = yield* startTicket(runtime, "google", "signup");

  const crossed = yield* get(runtime, authorizeUrl("microsoft", ticket));

  expect(crossed.status).toBe(redirectStatus);
  expect(crossed.headers.get("set-cookie")).toBeNull();
  yield* drained(crossed);

  const raced = yield* Effect.all(
    [get(runtime, authorizeUrl("google", ticket)), get(runtime, authorizeUrl("google", ticket))],
    { concurrency: "unbounded" }
  );

  yield* Effect.forEach(raced, drained, { discard: true });
  expect(raced.map(pkceCookie).filter((cookie) => cookie !== "")).toHaveLength(1);
  expect(yield* statusOf(runtime, "microsoft", proof)).toMatchObject({ code: invalidStatus });
});

const browserCarriers: ReadonlyArray<Readonly<Record<string, string>>> = [
  { origin: browserOrigins.production },
  { cookie: "__Host-fidy_session=x" },
];

const refusesForeignBrowsers = Effect.fn(function* () {
  const runtime = yield* sharedRuntime;
  const { pairing, proof, ticket } = yield* startTicket(runtime, "google", "signup");
  const other = yield* appPairing(runtime);

  const authorized = yield* get(runtime, authorizeUrl("google", ticket));

  yield* drained(authorized);
  const authorization = new URL(authorized.headers.get("location") ?? "");
  const callback = callbackUrl("google", authorization, "foreign");

  const returns = yield* Effect.forEach(
    [noHeaders, { cookie: `__Host-fidy_google=${"c".repeat(43)}` }],
    (headers) => returnFrom(runtime, callback, headers)
  );

  yield* Effect.forEach(returns, drained, { discard: true });
  expect(returns.map((returned) => returned.headers.get("location"))).toEqual([
    appProviderReturn,
    appProviderReturn,
  ]);
  expect((yield* statusOf(runtime, "google", proof)).body).not.toContain("verified");
  yield* pendingRedemption(runtime, pairing);

  const substituted = { ...proof, privateVerifier: other.proof.privateVerifier };

  yield* Effect.forEach(
    [appProviderPaths.google.status, appProviderPaths.google.complete],
    (path) => refused(invalidStatus, post(runtime, path, Option.some(substituted))),
    { discard: true }
  );

  yield* Effect.forEach(
    [appProviderPaths.google.status, appProviderPaths.google.complete],
    (path) =>
      Effect.forEach(
        browserCarriers,
        (headers) =>
          refused(
            forbiddenStatus,
            send(runtime, path, { method: "POST", body: Option.some(proof), headers })
          ),
        { discard: true }
      ),
    { discard: true }
  );
});

beforeAll(nativeBrowserPlatform.pipe(warmSharedNativeRuntime({})));

afterAll(closeSharedNativeRuntimes);

it.layer(NodeFileSystem.layer, { excludeTestServices: true })(
  "Fidy app provider authentication",
  (it) => {
    it.effect.each(providers)(
      "%s signs the app up and in through a one-use ticket, never minting a session in the callback",
      signsUpAndIn
    );

    it.effect("signs a provider-linked fixture User in", () =>
      Effect.gen(function* () {
        const runtime = yield* sharedRuntime;
        const fixtureUser = freshFixtureUser();

        yield* prepareFixtureUser(runtime.miniflare, fixtureUser);
        yield* linkFixtureProviders(runtime.miniflare, fixtureUser);
        yield* Effect.forEach(
          providers,
          (provider) => signsFixtureIn(runtime, fixtureUser, provider),
          { discard: true }
        );
      })
    );

    it.effect(
      "keeps app and browser provider attempts apart and refuses browser carriers",
      keepsCarriersApart
    );

    it.effect(
      "refuses to complete a relayed ticket without the return proof sent to the signing-in device",
      refusesRelayedTickets
    );

    it.effect(
      "refuses a ticket at another provider and admits one of two concurrent authorizations",
      refusesSubstitutedTickets
    );

    it.effect(
      "keeps an attempt pending when the callback reaches a browser without its PKCE cookie",
      refusesForeignBrowsers
    );
  }
);
