import { Effect, Function, Schema } from "effect";
import type { Miniflare } from "miniflare";
import {
  type AuthenticationProvider,
  ProviderBrowserProof,
} from "~/provider-authentication/declarations";
import { webSignupDisclosure } from "~/consent/operations";
import { native } from "./user-store.test-fixture";
import { browserOrigins, productionTopology } from "~/runtime/runtime-contract";
import { expect } from "vitest";
import { newId } from "~/secret-material/secret-material";

const okStatus = 200;

const redirectStatus = 303;

type ResponseEffect = Effect.Effect<Awaited<ReturnType<Miniflare["dispatchFetch"]>>>;

type Verified = Readonly<{
  proof: typeof ProviderBrowserProof.Type;
  attempt: string;
  review: unknown;
}>;

type LoginOptions = Readonly<{ provider: AuthenticationProvider; scenario: string }>;

type Begun = Readonly<{
  proof: typeof ProviderBrowserProof.Type;
  authorization: URL;
  cookie: string;
}>;

type Browser = Readonly<{
  api: string;
  headers: Record<string, string>;
  post: (path: string, data: unknown) => ResponseEffect;
  pair: Effect.Effect<typeof ProviderBrowserProof.Type, Schema.SchemaError>;
  verified: (subject: string) => Effect.Effect<Verified, Schema.SchemaError>;
  begin: (provider: AuthenticationProvider) => Effect.Effect<Begun, Schema.SchemaError>;
  login: (subject: string, options: LoginOptions) => Effect.Effect<Verified, Schema.SchemaError>;
}>;

const sharedSource = "192.0.2.1";

const sourceGroup = /[0-9a-f]{4}/gu;

const sourceGroups = 4;

export const freshBrowserSource = (): string =>
  "2001:db8::" +
  (newId().replaceAll("-", "").match(sourceGroup) ?? []).slice(-sourceGroups).join(":");

const transport = (
  runtime: Miniflare,
  source: string
): Pick<Browser, "api" | "headers" | "post"> => {
  const api = `https://${productionTopology.ingress.hostname}`;

  const headers = {
    origin: browserOrigins.production,
    "content-type": "application/json",
    "CF-Connecting-IP": source,
    connection: "close",
  };

  const post = (path: string, data: unknown): ResponseEffect =>
    native(() =>
      runtime.dispatchFetch(api + path, {
        method: "POST",
        headers,
        body: JSON.stringify(data),
      })
    );

  return { api, headers, post };
};

const browserWithIntent = (
  runtime: Miniflare,
  intent: "signup" | "login" | "link",
  source: string
): Browser => {
  const { api, headers, post } = transport(runtime, source);

  const pair = Effect.gen(function* () {
    const response = yield* post("/web/pairings", {});
    expect(response.status).toBe(okStatus);

    return yield* Schema.decodeUnknownEffect(ProviderBrowserProof)(
      yield* native(() => response.json())
    );
  });

  const begin = Effect.fn(function* (provider: AuthenticationProvider) {
    const proof = yield* pair;

    const started = yield* post(
      `/web/providers/${provider}/start`,
      intent === "signup"
        ? { ...proof, intent, consentRevision: webSignupDisclosure().revision }
        : { ...proof, intent }
    );

    expect(started.status).toBe(okStatus);
    const cookie = started.headers.get("set-cookie")?.split(";")[0] ?? "";

    const { authorizationUrl } = yield* Schema.decodeUnknownEffect(
      Schema.Struct({ authorizationUrl: Schema.String })
    )(yield* native(() => started.json()));

    const authorization = new URL(authorizationUrl);

    return { proof, authorization, cookie };
  });

  const login = Effect.fn(function* (subject: string, { provider, scenario }: LoginOptions) {
    const { proof, authorization, cookie } = yield* begin(provider);
    const state = authorization.searchParams.get("state") ?? "";
    const nonce = authorization.searchParams.get("nonce") ?? "";
    const callback = new URL(`/providers/${provider}/callback`, api);
    callback.search = new URLSearchParams({
      state,
      code: nonce + "." + subject + "." + scenario,
    }).toString();

    const response = yield* native(() =>
      runtime.dispatchFetch(callback.href, { headers: { ...headers, cookie }, redirect: "manual" })
    );

    expect(response.status).toBe(redirectStatus);
    yield* native(() => response.arrayBuffer());
    const status = yield* post(`/web/providers/${provider}/status`, proof);
    expect(status.status).toBe(okStatus);
    const review = yield* native(() => status.json());

    return { proof, attempt: state, review };
  });

  const verified = Effect.fn(function* (subject: string) {
    const value = yield* login(subject, { provider: "google", scenario: "valid" });

    expect(value.review).toEqual({ status: "verified" });

    return value;
  });

  return { api, headers, post, pair, verified, login, begin };
};

export const browser = (runtime: Miniflare): Browser =>
  browserWithIntent(runtime, "signup", sharedSource);

export const browserFrom: {
  (source: string): (runtime: Miniflare) => Browser;
  (runtime: Miniflare, source: string): Browser;
} = Function.dual(2, (runtime: Miniflare, source: string): Browser =>
  browserWithIntent(runtime, "signup", source)
);

export const loginOnlyBrowser = (runtime: Miniflare): Browser =>
  browserWithIntent(runtime, "login", sharedSource);

export const loginOnlyBrowserFrom: {
  (source: string): (runtime: Miniflare) => Browser;
  (runtime: Miniflare, source: string): Browser;
} = Function.dual(2, (runtime: Miniflare, source: string): Browser =>
  browserWithIntent(runtime, "login", source)
);

export const linkingBrowser = (runtime: Miniflare): Browser =>
  browserWithIntent(runtime, "link", sharedSource);

export { chatWith, signedWebhook } from "./signed-whatsapp.test-fixture";
