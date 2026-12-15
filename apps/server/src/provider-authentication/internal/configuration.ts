import { installedOrigins } from "~/browser-transport/declarations";
import type { AuthenticationProvider } from "~/provider-authentication/declarations";
import { browserOrigins } from "~/runtime/runtime-contract";
import type { ProviderConfiguration } from "~/provider-authentication/provider-authentication-contract";

const bindingNames = {
  google: {
    id: "GOOGLE_CLIENT_ID",
    secret: "GOOGLE_CLIENT_SECRET",
    redirect: "GOOGLE_REDIRECT_URI",
    sameSite: "Lax",
  },
  microsoft: {
    id: "MICROSOFT_CLIENT_ID",
    secret: "MICROSOFT_CLIENT_SECRET",
    redirect: "MICROSOFT_REDIRECT_URI",
    sameSite: "Lax",
  },
  apple: { id: "APPLE_SERVICES_ID", redirect: "APPLE_REDIRECT_URI", sameSite: "None" },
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
  cookieSameSite: "Lax" | "None";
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
  const secretPresent = !("secret" in names) || (environment[names.secret] ?? "").length > 0;
  const redirectUri = environment[names.redirect] ?? "";
  const origin = apiOrigins.get(environment.BROWSER_ORIGIN) ?? "";

  return {
    clientId,
    redirectUri,
    configured:
      secretPresent &&
      [clientId, origin].every((value) => value.length > 0) &&
      redirectUri === `${origin}/providers/${provider}/callback`,
    cookieName: `__Host-fidy_${provider}`,
    cookieSameSite: names.sameSite,
  };
};
