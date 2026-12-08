import type { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import type { StoreAlarm } from "../runtime/sqlite/contract";
import type { OAuthReviewBinding } from "../oauth-confirmation/contract";
import type { CanonicalAdmissionFailure } from "../canonical-admission/contract";
import type { OAuthCaller } from "../../src/shell/oauth-agents/contract";
import type { OwnedStatement } from "../../src/shell/owner-write/contract";
import type { UserId } from "../../src/core/identity/contract";
import type { OAuthConnectionId } from "../../src/core/oauth-agents/contract";
import type { OAuthCanonicalAdmission } from "../../src/shell/mcp/contract";
import { Context, Data, type Effect, Option } from "effect";

export class BootstrapUnavailable extends Data.TaggedError("BootstrapUnavailable")<{
  readonly cause: Option.Option<unknown>;
}> {}

export class OAuthMcpCallerUnavailable extends Data.TaggedError("OAuthMcpCallerUnavailable") {}

export type LocalOAuthInvocation = {
  subject: OAuthCaller;
  admission: OAuthCanonicalAdmission;
  review: (
    current: number
  ) => Effect.Effect<
    Option.Option<OAuthReviewBinding>,
    CanonicalAdmissionFailure,
    SqliteClient | StoreAlarm
  >;
};

export const CurrentOAuthInvocation = Context.Reference<Option.Option<LocalOAuthInvocation>>(
  "@fidy/cloudflare/CurrentOAuthInvocation",
  { defaultValue: Option.none }
);

export const oauthRouteCommandUrl = "https://directory.invalid/credentials/oauth";

export const oauthTokenDestinationUrl = "https://user.invalid/credentials/oauth/token";

export const oauthClientIdleMs = 2_592_000_000;

export const oauthClientUnusedMs = 86_400_000;

export const liveOAuthConnectionCondition = ({
  user,
  id,
  expiresAt,
  now,
}: Readonly<{
  user: UserId;
  id: OAuthConnectionId;
  expiresAt: number;
  now: number;
}>): OwnedStatement => ({
  sql: "SELECT 1 FROM oauth_connections WHERE user_id=? AND id=? AND expires_at_ms=? AND expires_at_ms>? AND revoked_at_ms IS NULL",
  params: [user, id, expiresAt, now],
});
