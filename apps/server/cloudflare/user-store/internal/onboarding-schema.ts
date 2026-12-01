const dayMs = 86_400_000;

export const onboardingSequenceSchema = (): ReadonlyArray<string> => [
  "CREATE TABLE onboarding_activations(user_id TEXT PRIMARY KEY REFERENCES users(id),activated_ms INTEGER NOT NULL,email_offer_turn TEXT,next_offer_ms INTEGER NOT NULL,next_offer TEXT CHECK(next_offer IN('weekly-summary','manual-entry-reminder','none'))) STRICT",
  "CREATE INDEX onboarding_next_offer ON onboarding_activations(next_offer_ms) WHERE next_offer IS NULL",
  "ALTER TABLE forwarded_email_receipts ADD COLUMN admission TEXT NOT NULL DEFAULT 'automatic' CHECK(admission IN('manual','automatic'))",
  `CREATE TRIGGER record_activation AFTER INSERT ON transactions BEGIN INSERT INTO onboarding_activations(user_id,activated_ms,next_offer_ms) VALUES(NEW.user_id,NEW.created_at_ms,NEW.created_at_ms+${dayMs}) ON CONFLICT DO NOTHING; END`,
];

export const whatsappEndpointSchema = (): ReadonlyArray<string> => [
  "ALTER TABLE users ADD COLUMN whatsapp_endpoint TEXT",
];

export const emailCaptureFingerprintSchema = (): ReadonlyArray<string> => [
  "ALTER TABLE forwarded_email_receipts ADD COLUMN capture_fingerprint TEXT",
  "CREATE UNIQUE INDEX email_capture_fingerprint ON forwarded_email_receipts(user_id,capture_fingerprint)",
];
