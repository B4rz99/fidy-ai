import type { OwnedStatement } from "~/owner-write/declarations";

export type ProviderConfiguration = Readonly<{ BROWSER_ORIGIN: string }> &
  Partial<
    Readonly<{
      GOOGLE_CLIENT_ID: string;
      GOOGLE_CLIENT_SECRET: string;
      GOOGLE_REDIRECT_URI: string;
      MICROSOFT_CLIENT_ID: string;
      MICROSOFT_CLIENT_SECRET: string;
      MICROSOFT_REDIRECT_URI: string;
      APPLE_SERVICES_ID: string;
      APPLE_TEAM_ID: string;
      APPLE_KEY_ID: string;
      APPLE_PRIVATE_KEY: string;
      APPLE_REDIRECT_URI: string;
    }>
  >;

export const providerCredentialQuery = (user: string): OwnedStatement => ({
  sql: "SELECT EXISTS(SELECT 1 FROM provider_credentials WHERE user_id=?) AS established",
  params: [user],
});
