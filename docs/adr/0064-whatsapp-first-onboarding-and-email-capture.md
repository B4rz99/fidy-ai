# WhatsApp-first onboarding and email capture

- **Status:** Accepted
- **Date:** 2026-11-30
- **Amended:** 2026-12-01 — Notices, WhatsApp connection for web-created Users, one onboarding owner
  and the model-safe redaction rule.
- **Amended:** 2026-12-06 — A missing committed WhatsApp connection route is recreated from the
  stored WhatsAppIdentity; only a route held by another User detaches the identity, and the web
  standing then offers a new code. Transient Directory failures keep the identity and retry. A
  pinned signup route retries its idempotent User creation from the Directory alarm with backoff
  before establishment, and a refused creation releases the route and exchange.
- **Amended:** 2026-12-06 — [ADR 0065](0065-mcp-first-onboarding.md): a Notice is one record that
  isn't tied to a channel, which agents also read, and onboarding steps are decided from each User's
  facts.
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

- **Notices.** Onboarding, WhatsApp connection and email-capture announcements are Notices: the
  owner stages it in the same transaction as the fact it announces, and the User's alarm delivers it through the retained
  WhatsApp send path (Directory route, spend, delivery evidence). Notice kinds form one closed set;
  a kind is either window text or an approved template. A Notice is never resent once its send has
  started. The Gmail forwarding verification Notice is a template so it arrives outside the 24-hour
  window; Manual forward and unsupported-sender Notices are window text, dropped and logged when the
  window is closed. The next-day onboarding offer, the weekly summary and the reminders are
  proactive messages outside the Notice set: Insights delivers them with their own Consent
  decision, caps and retries.
- **WhatsApp connection.** A web-created User connects WhatsApp with a one-time code shown in the
  web app, valid for 10 minutes. Sending the code from WhatsApp shows the WhatsApp connection
  disclosure, its own Consent revision; after «Acepto», the web app asks the User to confirm the
  masked number before the WhatsAppIdentity is attached. A caller whose phone number WhatsApp
  withholds is refused, and an expired or stale connection attempt is answered as expired, never
  with the signup invitation. Fidy never merges two Users.
- **Retired pending-consent draft.** The unused `draftPendingConsent` and `PendingConsentDraft`
  policy are retired. The Directory's WhatsApp consent exchange and its explicit decision,
  disclosure and expiry state carry the pending decision the draft used to describe.
- **One onboarding owner.** Activation, the email offer, the next-day offer, the welcome and the
  trial-end linking reminder belong to one onboarding owner. It changes other owners' data only
  through their published operations: Directory WhatsApp routes, Users and WhatsAppIdentities
  through Identity, ConsentRecords through Consent and WebSessions through the web-session owner.
  It reads Directory routes, forwarding standing, ProviderCredentials and paid Subscriptions through
  their owners' published readings; like other User Store owners, it reads the User row and the
  erasure request directly.
- **Forwarding read counts as enabled.** Asking Fidy for the Forwarding address counts as forwarding
  enabled, so the post-Activation email offer is skipped.
- **Model-safe text.** Only one function produces the text a model may read from an email. It
  removes every letter-free run of text holding 10 or more digits, unless the run is exactly one
  date or date-time or a `$` amount of at most 9 digits.

## Consequences

- A WhatsApp-only User who loses their WhatsApp account before linking a provider cannot recover.
- Automatic forwarding needs Gmail on a computer and captures only new emails.
- DKIM signing by each bank and its survival through Gmail forwarding must be confirmed with real
  emails before Automatic forwarding is enabled.
