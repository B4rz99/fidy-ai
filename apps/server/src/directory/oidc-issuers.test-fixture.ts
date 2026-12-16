export const fixtureTenant = "9188040d-6c67-4c5b-b112-36a304b66dad";

export const issuerOf = (company: string): string =>
  `https://login.microsoftonline.com/${company}/v2.0`;

export const fixtureProviderIssuers = {
  google: "https://accounts.google.com",
  microsoft: issuerOf(fixtureTenant),
  apple: "https://appleid.apple.com",
} as const;

export const appleIdentityTokenUrl = "https://appleid.fixture.invalid/identity-token";
