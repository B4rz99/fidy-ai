import { Schema } from "effect";

export const oauthReviewLifetimeMs = 600_000;

export const oauthAuthorizationCodeLifetimeMs = 60_000;

export const oauthAccessLifetimeMs = 600_000;

export const oauthRefreshLifetimeMs = 2_592_000_000;

const oneWeekInDays = 7;

const oneMonthInDays = 30;

const threeMonthsInDays = 90;

const oneYearInDays = 365;

export const oauthConnectionLifetimeDayOptions = [
  oneWeekInDays,
  oneMonthInDays,
  threeMonthsInDays,
  oneYearInDays,
] as const;

export const OAuthConnectionLifetimeDays = Schema.Literals(
  oauthConnectionLifetimeDayOptions
).annotate({
  identifier: "OAuthConnectionLifetimeDays",
});

export type OAuthConnectionLifetimeDays = typeof OAuthConnectionLifetimeDays.Type;

export const defaultOAuthConnectionLifetimeDays = oneYearInDays;

export type OAuthExpirationReview = Readonly<{
  current: number;
  reviewedAt: number;
  expiresAt: number;
  lifetimeDays: OAuthConnectionLifetimeDays;
}>;

export type OAuthCredentialExpirations = Readonly<{
  accessExpiresAt: number;
  refreshExpiresAt: number;
}>;

export const OAuthClientId = Schema.String.check(Schema.isUUID()).pipe(
  Schema.brand("OAuthClientId")
);

export type OAuthClientId = typeof OAuthClientId.Type;

export const OAuthConnectionId = Schema.String.check(Schema.isUUID()).pipe(
  Schema.brand("OAuthConnectionId")
);

export type OAuthConnectionId = typeof OAuthConnectionId.Type;

export const OAuthCredentialId = Schema.String.check(Schema.isUUID()).pipe(
  Schema.brand("OAuthCredentialId")
);

export type OAuthCredentialId = typeof OAuthCredentialId.Type;
