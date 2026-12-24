import { Effect, Redacted } from "effect";
import { FetchHttpClient, HttpBody, type HttpClient, HttpClientRequest } from "effect/http";
import { providerTransport } from "./transport";
import {
  type AppleSigningKeysHttpService,
  ProviderOidcHttpRequest,
  type ProviderOidcHttpService,
} from "~/outbound-http/declarations";

const maximumResponseBytes = 32768;

const oidcDestinations = {
  google: {
    keys: "https://www.googleapis.com/oauth2/v3/certs",
    token: "https://oauth2.googleapis.com/token",
  },
  microsoft: {
    keys: "https://login.microsoftonline.com/common/discovery/v2.0/keys",
    token: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
  },
  apple: {
    keys: "https://appleid.apple.com/auth/keys",
    token: "https://appleid.apple.com/auth/token",
  },
} as const;

export const oidcHttp = (
  input: Readonly<{
    provider: keyof typeof oidcDestinations;
    clientId: string;
    clientSecret: Redacted.Redacted<string>;
    redirectUri: string;
    httpClient: HttpClient.HttpClient;
  }>
): ProviderOidcHttpService => {
  const http = providerTransport(input.provider)(input.httpClient);
  const destinations = oidcDestinations[input.provider];

  return {
    execute: (request): ReturnType<ProviderOidcHttpService["execute"]> => {
      const prepared = ProviderOidcHttpRequest.$is("SigningKeys")(request)
        ? HttpClientRequest.get(destinations.keys)
        : HttpClientRequest.post(destinations.token, {
            body: HttpBody.text(
              new URLSearchParams({
                grant_type: "authorization_code",
                client_id: input.clientId,
                client_secret: Redacted.value(input.clientSecret),
                redirect_uri: input.redirectUri,
                code: Redacted.value(request.code),
                code_verifier: Redacted.value(request.verifier),
              }).toString(),
              "application/x-www-form-urlencoded"
            ),
          });

      return http
        .execute(prepared, maximumResponseBytes)
        .pipe(
          Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
          Effect.timeout("5 seconds")
        );
    },
  };
};

export const appleSigningKeysHttp = (
  httpClient: HttpClient.HttpClient
): AppleSigningKeysHttpService => ({
  signingKeys: providerTransport("apple")(httpClient)
    .execute(HttpClientRequest.get(oidcDestinations.apple.keys), maximumResponseBytes)
    .pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      Effect.timeout("5 seconds")
    ),
});
