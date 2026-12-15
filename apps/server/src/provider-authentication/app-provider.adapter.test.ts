import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Option, Redacted, Schema } from "effect";
import type { Miniflare } from "miniflare";
import { expect } from "vitest";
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
import { browserOrigins, productionTopology } from "../../cloudflare/runtime/contract";
import {
  appFixtureUsers,
  linkFixtureProviders,
  prepareFixtureUser,
} from "../../cloudflare/app-login.test-fixture";
import { native, nativeBrowserPlatform } from "../../cloudflare/user-store.test-fixture";

const api = `https://${productionTopology.ingress.hostname}`;

const okStatus = 200;

const invalidStatus = 400;

const forbiddenStatus = 403;

const redirectStatus = 303;

type Response = Awaited<ReturnType<Miniflare["dispatchFetch"]>>;

const appHeaders = { "content-type": "application/json", "CF-Connecting-IP": "192.0.2.7" };

type Sent = Readonly<{
  method: "GET" | "POST";
  body: Option.Option<unknown>;
  headers: Readonly<Record<string, string>>;
}>;

const send = (
  runtime: Miniflare,
  path: string,
  { method, body, headers }: Sent
): Effect.Effect<Response> =>
  native(() =>
    runtime.dispatchFetch(api + path, {
      method,
      headers: { ...appHeaders, ...headers },
      body: Option.getOrUndefined(Option.map(body, (value) => JSON.stringify(value))),
      redirect: "manual",
    })
  );

const noHeaders: Readonly<Record<string, string>> = {};

const post = (
  runtime: Miniflare,
  path: string,
  body: Option.Option<unknown> = Option.none()
): Effect.Effect<Response> => send(runtime, path, { method: "POST", body, headers: noHeaders });

const get = (
  runtime: Miniflare,
  path: string,
  headers: Readonly<Record<string, string>> = noHeaders
): Effect.Effect<Response> => send(runtime, path, { method: "GET", body: Option.none(), headers });

const json = Effect.fn(function* <A>(response: Response, schema: Schema.Codec<A, unknown>) {
  return yield* Schema.decodeUnknownEffect(schema)(yield* native(() => response.json()));
});

const drained = (response: Response): Effect.Effect<ArrayBuffer> =>
  native(() => response.arrayBuffer());

const appPairing = Effect.fn(function* (runtime: Miniflare) {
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

const signIn = Effect.fn(function* (
  runtime: Miniflare,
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
  const { pairing, proof } = yield* appPairing(runtime);

  const started = yield* post(
    runtime,
    appProviderPaths[provider].start,
    Option.some(startBody(proof, intent))
  );

  expect(started.status).toBe(okStatus);
  expect(started.headers.get("set-cookie")).toBeNull();
  const { ticket } = yield* json(started, Ticket);

  const authorized = yield* get(runtime, authorizeUrl(provider, ticket));
  expect(authorized.status).toBe(redirectStatus);
  yield* drained(authorized);
  const authorization = new URL(authorized.headers.get("location") ?? "");
  const cookie = (authorized.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

  expect(cookie).toMatch(new RegExp(`^__Host-fidy_${provider}=[A-Za-z0-9_-]{43}$`, "u"));
  expect(authorization.searchParams.get("code_challenge_method")).toBe("S256");

  const replayed = yield* get(runtime, authorizeUrl(provider, ticket));
  expect(replayed.status).toBe(redirectStatus);
  expect(replayed.headers.get("location")).toBe(appProviderReturn);
  expect(replayed.headers.get("set-cookie")).toBeNull();
  yield* drained(replayed);

  const callback = new URL(`/providers/${provider}/callback`, api);
  callback.search = new URLSearchParams({
    state: authorization.searchParams.get("state") ?? "",
    code: `${authorization.searchParams.get("nonce") ?? ""}.${subject}.valid`,
  }).toString();

  const returned = yield* native(() =>
    runtime.dispatchFetch(callback.href, { headers: { cookie }, redirect: "manual" })
  );

  expect(returned.status).toBe(redirectStatus);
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

const redeem = Effect.fn(function* (runtime: Miniflare, pairing: StartedBrowserLoginPairing) {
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
  runtime: Miniflare,
  provider: AuthenticationProvider,
  proof: CompletionProof
) {
  const completed = yield* post(runtime, appProviderPaths[provider].complete, Option.some(proof));

  return yield* native(() => completed.json());
});

const signsUpAndIn = Effect.fn(function* (provider: AuthenticationProvider) {
  const runtime = yield* (yield* nativeBrowserPlatform)();

  const signup = yield* signIn(runtime, { provider, subject: "app-user", intent: "signup" });

  expect(yield* complete(runtime, provider, signup.proof)).toMatchObject({ status: "created" });

  const first = yield* redeem(runtime, signup.pairing);

  const user = yield* get(runtime, "/user", {
    authorization: "Bearer " + Redacted.value(first.session),
  });

  expect(user.status).toBe(okStatus);
  yield* drained(user);

  const login = yield* signIn(runtime, { provider, subject: "app-user", intent: "login" });

  expect(yield* complete(runtime, provider, login.proof)).toEqual({ status: "approved" });
  yield* redeem(runtime, login.pairing);
});

const signsFixtureIn = Effect.fn(function* (runtime: Miniflare, provider: AuthenticationProvider) {
  const login = yield* signIn(runtime, {
    provider,
    subject: appFixtureUsers.alice.subject,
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
  const runtime = yield* (yield* nativeBrowserPlatform)();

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
  const runtime = yield* (yield* nativeBrowserPlatform)();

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

it.layer(NodeFileSystem.layer, { excludeTestServices: true })(
  "Fidy app provider authentication",
  (it) => {
    it.effect.each(providers)(
      "%s signs the app up and in through a one-use ticket, never minting a session in the callback",
      signsUpAndIn
    );

    it.effect("signs a provider-linked fixture User in", () =>
      Effect.gen(function* () {
        const runtime = yield* (yield* nativeBrowserPlatform)();

        yield* prepareFixtureUser(runtime, appFixtureUsers.alice);
        yield* linkFixtureProviders(runtime, appFixtureUsers.alice);
        yield* Effect.forEach(providers, (provider) => signsFixtureIn(runtime, provider), {
          discard: true,
        });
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
  }
);
