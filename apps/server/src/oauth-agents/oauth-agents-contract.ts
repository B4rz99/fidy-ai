import type { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import type { OAuthReviewBinding } from "~/oauth-confirmation/oauth-confirmation-contract";
import type { CanonicalAdmissionFailure } from "~/canonical-admission/canonical-admission-contract";
import type { OAuthCaller } from "./declarations";
import type { OAuthCanonicalAdmission } from "~/mcp/declarations";
import { Context, Data, type Effect, Option } from "effect";
import type { StoreAlarm } from "~/runtime/sqlite/sqlite-contract";
import type { UserId } from "~/identity/model.pure";
import type { OwnedStatement } from "~/owner-write/declarations";
import type { OAuthConnectionId } from "./model.pure";
import type { FreshSessionSubject } from "~/web-session/declarations";

export class BootstrapUnavailable extends Data.TaggedError("BootstrapUnavailable")<{
  readonly cause: Option.Option<unknown>;
}> {}

export class OAuthMcpCallerUnavailable extends Data.TaggedError("OAuthMcpCallerUnavailable") {}

export class ReviewNotApprovable extends Data.TaggedError("ReviewNotApprovable")<{
  readonly reason: "expired" | "claimed" | "cancelled" | "choice" | "exchanged";
}> {}

export class ProcessingConsentInactive extends Data.TaggedError("ProcessingConsentInactive") {}

export class ApproverRefused extends Data.TaggedError("ApproverRefused") {}

export class ApprovalUnavailable extends Data.TaggedError("ApprovalUnavailable") {}

export type OAuthApprovalRefusal =
  | ReviewNotApprovable
  | ProcessingConsentInactive
  | ApproverRefused
  | ApprovalUnavailable;

export type VerifiedProviderApprover = Readonly<{
  user: UserId;
  creates: boolean;
  admit: Effect.Effect<void, ApproverRefused | ApprovalUnavailable, SqliteClient | StoreAlarm>;
}>;

export type OAuthApprover = Data.TaggedEnum<{
  SignedIn: { readonly session: FreshSessionSubject };
  ProviderVerified: { readonly verified: VerifiedProviderApprover };
}>;

export const OAuthApprover = Data.taggedEnum<OAuthApprover>();

export type ProveProviderApproval = (input: {
  readonly handoff: string;
  readonly pairing: {
    readonly pairingId: string;
    readonly privateVerifier: string;
  };
  readonly requestId: string;
}) => Effect.Effect<VerifiedProviderApprover, ApproverRefused | ApprovalUnavailable, SqliteClient>;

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

export const liveOAuthConnectionExistsCondition = ({
  user,
  id,
  expiresAt,
  now,
}: Readonly<{
  user: OwnedStatement;
  id: OwnedStatement;
  expiresAt: OwnedStatement;
  now: number;
}>): OwnedStatement => ({
  sql: `EXISTS(SELECT 1 FROM oauth_connections WHERE user_id=${user.sql} AND id=${id.sql} AND expires_at_ms=${expiresAt.sql} AND expires_at_ms>? AND revoked_at_ms IS NULL)`,
  params: [...user.params, ...id.params, ...expiresAt.params, now],
});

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
}>): OwnedStatement => {
  const exists = liveOAuthConnectionExistsCondition({
    user: { sql: "?", params: [user] },
    id: { sql: "?", params: [id] },
    expiresAt: { sql: "?", params: [expiresAt] },
    now,
  });

  return {
    sql: `SELECT 1 WHERE ${exists.sql}`,
    params: exists.params,
  };
};
