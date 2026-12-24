import { installedOrigins } from "~/browser-transport/declarations";
import type { AuthenticationProvider } from "~/provider-authentication/declarations";
import { browserOrigins } from "~/runtime/runtime-contract";
import type { ProviderConfiguration } from "~/provider-authentication/provider-authentication-contract";

const bindingNames = {
  google: {
    id: "GOOGLE_CLIENT_ID",
    credentials: ["GOOGLE_CLIENT_SECRET"],
    redirect: "GOOGLE_REDIRECT_URI",
  },
  microsoft: {
    id: "MICROSOFT_CLIENT_ID",
    credentials: ["MICROSOFT_CLIENT_SECRET"],
    redirect: "MICROSOFT_REDIRECT_URI",
  },
  apple: {
    id: "APPLE_SERVICES_ID",
    credentials: ["APPLE_TEAM_ID", "APPLE_KEY_ID", "APPLE_PRIVATE_KEY"],
    redirect: "APPLE_REDIRECT_URI",
  },
} as const;

const apiOrigins = new Map<string, string>([
  [browserOrigins.production, installedOrigins.production.api],
  [browserOrigins.acceptance, "https://127.0.0.1:4174"],
  [browserOrigins.local, "http://localhost:8787"],
]);

type ProviderSettings = Readonly<{
  clientId: string;
  redirectUri: string;
  configured: boolean;
  cookieName: `__Host-fidy_${AuthenticationProvider}`;
}>;

export const providerConfiguration = ({
  environment,
  provider,
}: Readonly<{
  environment: ProviderConfiguration;
  provider: AuthenticationProvider;
}>): ProviderSettings => {
  const names = bindingNames[provider];
  const clientId = environment[names.id] ?? "";
  const credentials = names.credentials.map((name) => environment[name] ?? "");
  const redirectUri = environment[names.redirect] ?? "";
  const origin = apiOrigins.get(environment.BROWSER_ORIGIN) ?? "";

  return {
    clientId,
    redirectUri,
    configured:
      [clientId, origin, ...credentials].every((value) => value.length > 0) &&
      redirectUri === `${origin}/providers/${provider}/callback`,
    cookieName: `__Host-fidy_${provider}`,
  };
};
