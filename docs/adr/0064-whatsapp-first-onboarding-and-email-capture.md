# WhatsApp-first onboarding and email capture

- **Status:** Accepted
- **Date:** 2026-11-30
- **Amends:** [ADR 0020](0020-mandatory-verified-email-authentication-and-recovery.md) (a
  ProviderCredential is no longer required to create a User) and
  [ADR 0025](0025-evidence-backed-notification-interpretation.md) (unknown formats get a model
  fallback).

Onboarding took about twelve actions across WhatsApp and the browser, and forwarded email intake
was closed for lack of sender verification. Fidy's value is that expenses are recorded
automatically, so a User must reach Activation in three actions and see email capture work soon
after.

## Decision

- **Signup in WhatsApp.** Any first message from an unknown BSUID gets the Consent disclosure and an
  "Acepto" button. Accepting creates the User, ConsentRecord, TrialPeriod and WhatsAppIdentity
  atomically, then Fidy invites a first expense. Linking Google or Microsoft is requested at the
  first web access or before the TrialPeriod ends.
- **Forwarding, not Gmail read access.** `gmail.readonly` requires a paid annual CASA assessment to
  serve more than 100 users; Fidy pays for no certification before the product is validated.
- **Forwarding address domain.** Forwarding addresses live on `fidymail.com`, a separate Cloudflare
  zone whose Email Routing catch-all delivers every address to the Email Worker. Cloudflare allows a
  catch-all only on a zone apex, and the `fidyapp.com` MX records stay with Google Workspace.
- **Supported senders only.** A Forwarding address accepts only emails from supported senders
  (`BBVA@bbvanet.com.co`, `DAVIbankInforma@davibank.com`, `noreply@rappicard.co`). Automatic
  forwarding requires a valid DKIM signature verified by Fidy; a Manual forward, used as the
  onboarding demonstration, is accepted when its quoted sender is supported. A forged email only
  affects the ledger of the address's User ([ADR 0022](0022-forwarded-email-is-untrusted-financial-evidence.md)).
- **Model fallback.** Emails without a deterministic format are interpreted by the hosted model
  after complete financial identifiers are removed, and retained as IngestSamples for a future
  format. Category comes from the User's keyword rules, else from one model call without
  reasoning that sees only the Counterparty, the amount and the redacted email text as description,
  and chooses a label of the active Category revision. Confident results become Transactions
  directly; uncertain extractions or Categories, invented Categories and provider failures become
  NeedsReviewItems.
- **Rendered text only.** Interpretation reads the rendered text of real bank emails: head, style
  and hidden elements and every attribute are ignored instead of refused, and stylesheets are not
  evaluated. Complete financial identifiers are removed from that text before any format or the
  model reads it; a format whose field loses its value sends the email to review.

## Consequences

- A WhatsApp-only User who loses their WhatsApp account before linking a provider cannot recover.
- Automatic forwarding needs Gmail on a computer and captures only new emails.
- DKIM signing by each bank and its survival through Gmail forwarding must be confirmed with real
  emails before Automatic forwarding is enabled.
