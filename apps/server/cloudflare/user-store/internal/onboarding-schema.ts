export const forwardedEmailAdmissionSchema = (): ReadonlyArray<string> => [
  "ALTER TABLE forwarded_email_receipts ADD COLUMN admission TEXT NOT NULL DEFAULT 'automatic' CHECK(admission IN('manual','automatic'))",
];

export const whatsappEndpointSchema = (): ReadonlyArray<string> => [
  "ALTER TABLE users ADD COLUMN whatsapp_endpoint TEXT",
];

export const emailCaptureFingerprintSchema = (): ReadonlyArray<string> => [
  "ALTER TABLE forwarded_email_receipts ADD COLUMN capture_fingerprint TEXT",
  "CREATE UNIQUE INDEX email_capture_fingerprint ON forwarded_email_receipts(user_id,capture_fingerprint)",
];
