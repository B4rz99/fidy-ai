import type { OwnedStatement } from "../../src/shell/owner-write/contract";

export type ProviderConfiguration = Readonly<{ BROWSER_ORIGIN: string }> &
  Partial<
    Readonly<{
      GOOGLE_CLIENT_ID: string;
      GOOGLE_CLIENT_SECRET: string;
      GOOGLE_REDIRECT_URI: string;
      MICROSOFT_CLIENT_ID: string;
      MICROSOFT_CLIENT_SECRET: string;
      MICROSOFT_REDIRECT_URI: string;
    }>
  >;

export const providerCredentialExistsCondition = (user: OwnedStatement): OwnedStatement => ({
  sql: `EXISTS(SELECT 1 FROM provider_credentials WHERE user_id=${user.sql})`,
  params: user.params,
});

export const providerCredentialQuery = (user: string): OwnedStatement => {
  const exists = providerCredentialExistsCondition({ sql: "?", params: [user] });

  return {
    sql: `SELECT ${exists.sql} AS established`,
    params: exists.params,
  };
};
