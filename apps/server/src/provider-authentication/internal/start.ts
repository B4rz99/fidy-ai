import { providerConfiguration } from "./configuration";
import { Clock, Effect, type PlatformError, Redacted, Schema } from "effect";
import { Base64Url } from "effect/encoding";
import { type AuthenticationProvider } from "~/provider-authentication/declarations";
import { DisclosureSnapshot } from "~/consent/model.pure";
import { digestBytes, newSecret } from "~/secret-material/secret-material";
import type { ProviderConfiguration } from "~/provider-authentication/provider-authentication-contract";

const successStatus = 200;

export const providerJson = ({
  body,
  status = 200,
  headers,
}: Readonly<{ body: object }> &
  Partial<Readonly<{ status: number; headers: HeadersInit }>>): Response => {
  const result = new Headers(headers);
  result.set("cache-control", "no-store");
  result.set("referrer-policy", "no-referrer");

  return Response.json(body, { status, headers: result });
};

const authorizationEndpoints = {
  google: "https://accounts.google.com/o/oauth2/v2/auth",
  microsoft: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
  apple: "https://appleid.apple.com/auth/authorize",
} as const;

export const authorizationUrl = ({
  environment,
  provider,
  state,
  nonce,
  challenge,
}: Readonly<{
  environment: ProviderConfiguration;
  provider: AuthenticationProvider;
  state: string;
  nonce: string;
  challenge: Uint8Array;
}>): string => {
  const configuration = providerConfiguration({ environment, provider });

  const authorization = new URL(authorizationEndpoints[provider]);

  authorization.search = new URLSearchParams({
    client_id: configuration.clientId,
    redirect_uri: configuration.redirectUri,
    response_type: "code",
    scope: "openid email",
    state,
    nonce,
    code_challenge: Base64Url.encode(challenge),
    code_challenge_method: "S256",
  }).toString();

  if (provider === "apple") authorization.searchParams.set("response_mode", "form_post");

  return authorization.href;
};

export const prepareAttempt = (
  disclosure: DisclosureSnapshot
): Effect.Effect<
  Readonly<{
    current: number;
    state: string;
    verifier: string;
    nonce: string;
    challenge: Uint8Array;
    snapshot: string;
  }>,
  Schema.SchemaError | PlatformError.PlatformError
> =>
  Effect.gen(function* () {
    const current = yield* Clock.currentTimeMillis;
    const state = Redacted.value(yield* newSecret);
    const verifier = Redacted.value(yield* newSecret);
    const nonce = Redacted.value(yield* newSecret);
    const challenge = yield* digestBytes(new TextEncoder().encode(verifier));

    const snapshot = yield* Schema.encodeEffect(Schema.fromJsonString(DisclosureSnapshot))(
      disclosure
    );

    return { current, state, verifier, nonce, challenge, snapshot };
  });

export const startedResponse = ({
  environment,
  provider,
  state,
  nonce,
  challenge,
  verifier,
}: Readonly<{
  environment: ProviderConfiguration;
  provider: AuthenticationProvider;
  state: string;
  nonce: string;
  challenge: Uint8Array;
  verifier: string;
}>): Response =>
  providerJson({
    body: {
      authorizationUrl: authorizationUrl({
        environment,
        provider,
        state,
        nonce,
        challenge,
      }),
    },
    status: successStatus,
    headers: { "set-cookie": verifierCookie({ environment, provider, verifier }) },
  });

export const verifierCookie = ({
  environment,
  provider,
  verifier,
}: Readonly<{
  environment: ProviderConfiguration;
  provider: AuthenticationProvider;
  verifier: string;
}>): string => {
  const { cookieName } = providerConfiguration({ environment, provider });

  return `${cookieName}=${verifier}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600`;
};

export const appTicketResponse = (ticket: string): Response =>
  providerJson({ body: { ticket }, status: successStatus });

const redirectStatus = 303;

export const redirectTo = ({
  location,
  cookie,
}: Readonly<{ location: string; cookie: string }>): Response =>
  new Response(null, {
    status: redirectStatus,
    headers: {
      location,
      "set-cookie": cookie,
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
    },
  });
