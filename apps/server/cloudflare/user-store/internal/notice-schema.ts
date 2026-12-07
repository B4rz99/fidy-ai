export const whatsappNoticeSchema = (): ReadonlyArray<string> => [
  `CREATE TABLE whatsapp_notices(id TEXT PRIMARY KEY NOT NULL,user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK(kind IN('Welcome','WhatsAppConnected','ForwardingAddress','ManualForwardOutcome','UnsupportedSender','GmailForwardingVerified','ProviderLinkReminder')),
  natural_key TEXT NOT NULL,notice_json TEXT,correlation TEXT NOT NULL UNIQUE,staged_ms INTEGER NOT NULL,not_before_ms INTEGER NOT NULL,
  expires_ms INTEGER NOT NULL,retain_until_ms INTEGER NOT NULL,due_ms INTEGER,attempts INTEGER NOT NULL DEFAULT 0,started_ms INTEGER,
  outcome TEXT CHECK(outcome IN('accepted','rejected','ambiguous','window_closed','withdrawn','unreachable','expired')),
  UNIQUE(user_id,kind,natural_key),CHECK((outcome IS NULL)=(due_ms IS NOT NULL)),CHECK(outcome IS NULL OR notice_json IS NULL)) STRICT`,
  "CREATE INDEX whatsapp_notice_due ON whatsapp_notices(due_ms) WHERE outcome IS NULL",
  "CREATE INDEX whatsapp_notice_retention ON whatsapp_notices(retain_until_ms) WHERE outcome IS NOT NULL",
  "CREATE INDEX whatsapp_notice_caps ON whatsapp_notices(user_id,kind,staged_ms)",
];

const seenNoticeTable = `CREATE TABLE whatsapp_notices_rebuilt(id TEXT PRIMARY KEY NOT NULL,user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK(kind IN('Welcome','WhatsAppConnected','ForwardingAddress','ManualForwardOutcome','UnsupportedSender','GmailForwardingVerified','ProviderLinkReminder')),
  natural_key TEXT NOT NULL,notice_json TEXT,correlation TEXT NOT NULL UNIQUE,staged_ms INTEGER NOT NULL,not_before_ms INTEGER NOT NULL,
  expires_ms INTEGER NOT NULL,retain_until_ms INTEGER NOT NULL,due_ms INTEGER,attempts INTEGER NOT NULL DEFAULT 0,started_ms INTEGER,
  outcome TEXT CHECK(outcome IN('accepted','rejected','ambiguous','window_closed','withdrawn','unreachable','expired')),seen_ms INTEGER,
  UNIQUE(user_id,kind,natural_key),CHECK((outcome IS NULL)=(due_ms IS NOT NULL))) STRICT`;

export const noticeSeenSchema = (): ReadonlyArray<string> => [
  seenNoticeTable,
  `INSERT INTO whatsapp_notices_rebuilt SELECT id,user_id,kind,natural_key,notice_json,correlation,staged_ms,not_before_ms,expires_ms,retain_until_ms,due_ms,attempts,started_ms,outcome,
  CASE WHEN outcome IS NOT NULL OR notice_json IS NULL THEN coalesce(started_ms,staged_ms) ELSE NULL END FROM whatsapp_notices`,
  "DROP TABLE whatsapp_notices",
  "ALTER TABLE whatsapp_notices_rebuilt RENAME TO whatsapp_notices",
  "CREATE INDEX whatsapp_notice_due ON whatsapp_notices(due_ms) WHERE outcome IS NULL",
  "CREATE INDEX whatsapp_notice_retention ON whatsapp_notices(retain_until_ms) WHERE outcome IS NOT NULL",
  "CREATE INDEX whatsapp_notice_caps ON whatsapp_notices(user_id,kind,staged_ms)",
];

const noticeColumns =
  "id,user_id,kind,natural_key,notice_json,correlation,staged_ms,not_before_ms,expires_ms,retain_until_ms,due_ms,attempts,started_ms,outcome,seen_ms";

const senderChangeNoticeTable = `CREATE TABLE whatsapp_notices_rebuilt(id TEXT PRIMARY KEY NOT NULL,user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK(kind IN('Welcome','WhatsAppConnected','ForwardingAddress','ManualForwardOutcome','UnsupportedSender','GmailForwardingVerified','ProviderLinkReminder','SupportedSendersChanged')),
  natural_key TEXT NOT NULL,notice_json TEXT,correlation TEXT NOT NULL UNIQUE,staged_ms INTEGER NOT NULL,not_before_ms INTEGER NOT NULL,
  expires_ms INTEGER NOT NULL,retain_until_ms INTEGER NOT NULL,due_ms INTEGER,attempts INTEGER NOT NULL DEFAULT 0,started_ms INTEGER,
  outcome TEXT CHECK(outcome IN('accepted','rejected','ambiguous','window_closed','withdrawn','unreachable','expired')),seen_ms INTEGER,
  UNIQUE(user_id,kind,natural_key),CHECK((outcome IS NULL)=(due_ms IS NOT NULL))) STRICT`;

export const senderChangeNoticeSchema = (): ReadonlyArray<string> => [
  senderChangeNoticeTable,
  `INSERT INTO whatsapp_notices_rebuilt SELECT ${noticeColumns} FROM whatsapp_notices`,
  "DROP TABLE whatsapp_notices",
  "ALTER TABLE whatsapp_notices_rebuilt RENAME TO whatsapp_notices",
  "CREATE INDEX whatsapp_notice_due ON whatsapp_notices(due_ms) WHERE outcome IS NULL",
  "CREATE INDEX whatsapp_notice_retention ON whatsapp_notices(retain_until_ms) WHERE outcome IS NOT NULL",
  "CREATE INDEX whatsapp_notice_caps ON whatsapp_notices(user_id,kind,staged_ms)",
  "ALTER TABLE forwarding_addresses ADD COLUMN announced_filter_revision TEXT",
];

const warningNoticeTable = `CREATE TABLE whatsapp_notices_rebuilt(id TEXT PRIMARY KEY NOT NULL,user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK(kind IN('Welcome','WhatsAppConnected','ForwardingAddress','ManualForwardOutcome','UnsupportedSender','GmailForwardingVerified','ProviderLinkReminder','SupportedSendersChanged','OAuthConnectionExpiring','TrialPeriodEnding')),
  natural_key TEXT NOT NULL,notice_json TEXT,correlation TEXT NOT NULL UNIQUE,staged_ms INTEGER NOT NULL,not_before_ms INTEGER NOT NULL,
  expires_ms INTEGER NOT NULL,retain_until_ms INTEGER NOT NULL,due_ms INTEGER,attempts INTEGER NOT NULL DEFAULT 0,started_ms INTEGER,
  outcome TEXT CHECK(outcome IN('accepted','rejected','ambiguous','window_closed','withdrawn','unreachable','expired')),seen_ms INTEGER,
  UNIQUE(user_id,kind,natural_key),CHECK((outcome IS NULL)=(due_ms IS NOT NULL))) STRICT`;

export const noticeWarningSchema = (): ReadonlyArray<string> => [
  warningNoticeTable,
  `INSERT INTO whatsapp_notices_rebuilt SELECT ${noticeColumns} FROM whatsapp_notices`,
  "DROP TABLE whatsapp_notices",
  "ALTER TABLE whatsapp_notices_rebuilt RENAME TO whatsapp_notices",
  "CREATE INDEX whatsapp_notice_due ON whatsapp_notices(due_ms) WHERE outcome IS NULL",
  "CREATE INDEX whatsapp_notice_retention ON whatsapp_notices(retain_until_ms) WHERE outcome IS NOT NULL",
  "CREATE INDEX whatsapp_notice_caps ON whatsapp_notices(user_id,kind,staged_ms)",
];

const captureReviewNoticeTable = `CREATE TABLE whatsapp_notices_rebuilt(id TEXT PRIMARY KEY NOT NULL,user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK(kind IN('Welcome','WhatsAppConnected','ForwardingAddress','ManualForwardOutcome','UnsupportedSender','GmailForwardingVerified','ProviderLinkReminder','SupportedSendersChanged','OAuthConnectionExpiring','TrialPeriodEnding','CaptureNeedsReview')),
  natural_key TEXT NOT NULL,notice_json TEXT,correlation TEXT NOT NULL UNIQUE,staged_ms INTEGER NOT NULL,not_before_ms INTEGER NOT NULL,
  expires_ms INTEGER NOT NULL,retain_until_ms INTEGER NOT NULL,due_ms INTEGER,attempts INTEGER NOT NULL DEFAULT 0,started_ms INTEGER,
  outcome TEXT CHECK(outcome IN('accepted','rejected','ambiguous','window_closed','withdrawn','unreachable','expired')),seen_ms INTEGER,
  UNIQUE(user_id,kind,natural_key),CHECK((outcome IS NULL)=(due_ms IS NOT NULL))) STRICT`;

export const captureReviewNoticeSchema = (): ReadonlyArray<string> => [
  captureReviewNoticeTable,
  `INSERT INTO whatsapp_notices_rebuilt SELECT ${noticeColumns} FROM whatsapp_notices`,
  "DROP TABLE whatsapp_notices",
  "ALTER TABLE whatsapp_notices_rebuilt RENAME TO whatsapp_notices",
  "CREATE INDEX whatsapp_notice_due ON whatsapp_notices(due_ms) WHERE outcome IS NULL",
  "CREATE INDEX whatsapp_notice_retention ON whatsapp_notices(retain_until_ms) WHERE outcome IS NOT NULL",
  "CREATE INDEX whatsapp_notice_caps ON whatsapp_notices(user_id,kind,staged_ms)",
];

export const noticeAgentVisibilitySchema = (): ReadonlyArray<string> => [
  "ALTER TABLE whatsapp_notices ADD COLUMN agent_visible INTEGER NOT NULL DEFAULT 1 CHECK(agent_visible IN(0,1))",
  "UPDATE whatsapp_notices SET agent_visible=0 WHERE kind='WhatsAppConnected'",
];
