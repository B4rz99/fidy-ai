import type { Effect, Option } from "effect";
import type { SchemaError } from "effect/Schema";
import type { SqlError } from "effect/sql";
import type { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import type { IanaTimeZone } from "~/core/_shared/context";
import type { NoticeMessage } from "~/core/notices/contract";
import type { E164PhoneNumber, UserId, WhatsAppAddress } from "~/core/identity/contract";
import type { HostedDeliveryCorrelationToken } from "~/shell/channels/whatsapp/contract";

export const noticeSchema = (): ReadonlyArray<string> => [
  `CREATE TABLE notices(id TEXT PRIMARY KEY NOT NULL,user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL,
  natural_key TEXT NOT NULL,notice_json TEXT,correlation TEXT NOT NULL UNIQUE,staged_ms INTEGER NOT NULL,not_before_ms INTEGER NOT NULL,
  expires_ms INTEGER NOT NULL,retain_until_ms INTEGER NOT NULL,due_ms INTEGER,attempts INTEGER NOT NULL DEFAULT 0,started_ms INTEGER,
  outcome TEXT CHECK(outcome IN('accepted','rejected','ambiguous','window_closed','withdrawn','unreachable','expired')),seen_ms INTEGER,
  dependency_kind TEXT NOT NULL DEFAULT 'Independent' CHECK(dependency_kind IN('Independent','ProviderLink','TrialPeriod','OAuthConnection')),
  dependency_connection_id TEXT,dependency_trial_ends_ms INTEGER,dependency_expires_ms INTEGER,
  agent_visible INTEGER NOT NULL DEFAULT 1 CHECK(agent_visible IN(0,1)),
  UNIQUE(user_id,kind,natural_key),CHECK((outcome IS NULL)=(due_ms IS NOT NULL))) STRICT`,
  `INSERT INTO notices(id,user_id,kind,natural_key,notice_json,correlation,staged_ms,not_before_ms,expires_ms,retain_until_ms,due_ms,attempts,started_ms,outcome,seen_ms,dependency_kind,dependency_connection_id,dependency_trial_ends_ms,dependency_expires_ms,agent_visible)
  SELECT id,user_id,kind,natural_key,notice_json,correlation,staged_ms,not_before_ms,expires_ms,retain_until_ms,due_ms,attempts,started_ms,outcome,
  CASE WHEN outcome IS NOT NULL OR notice_json IS NULL THEN coalesce(started_ms,staged_ms) ELSE NULL END,
  'Independent',NULL,NULL,NULL,
  CASE WHEN kind='WhatsAppConnected' THEN 0 ELSE 1 END FROM whatsapp_notices`,
  "DROP TABLE whatsapp_notices",
  "CREATE INDEX notice_due ON notices(due_ms) WHERE outcome IS NULL",
  "CREATE INDEX notice_retention ON notices(retain_until_ms) WHERE outcome IS NOT NULL",
  "CREATE INDEX notice_caps ON notices(user_id,kind,staged_ms)",
  "CREATE INDEX notice_unread_agent ON notices(user_id,agent_visible,not_before_ms,retain_until_ms,staged_ms,id) WHERE seen_ms IS NULL",
];

export type NoticeChannelContact = WhatsAppAddress &
  Readonly<{ sandboxPhone: Option.Option<E164PhoneNumber> }>;

export type NoticeChannelReach = Readonly<{
  contact: Option.Option<NoticeChannelContact>;
  lastInboundAt: Option.Option<number>;
  timeZone: IanaTimeZone;
  erasing: boolean;
}>;

export type NoticeSendOutcome = "accepted" | "rejected" | "ambiguous";

export type NoticeSendOnceResult = NoticeSendOutcome | "withheld" | "refused" | "unavailable";

export type NoticeSendOnceInput = Readonly<{
  user: UserId;
  operationId: string;
  correlation: HostedDeliveryCorrelationToken;
  deadline: number;
  contact: NoticeChannelContact;
  message: NoticeMessage;
  beforeStart: Effect.Effect<boolean, SqlError.SqlError | SchemaError, SqliteClient>;
}>;

export type NoticeChannel<SendE = never, SendR = never> = Readonly<{
  reach: (
    user: UserId
  ) => Effect.Effect<
    Option.Option<NoticeChannelReach>,
    SqlError.SqlError | SchemaError,
    SqliteClient
  >;
  sendOnce: (
    input: NoticeSendOnceInput
  ) => Effect.Effect<
    NoticeSendOnceResult,
    SqlError.SqlError | SchemaError | SendE,
    SqliteClient | SendR
  >;
}>;
