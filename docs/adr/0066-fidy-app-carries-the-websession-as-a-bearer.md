# The Fidy app carries the WebSession as a bearer

- **Status:** Accepted
- **Date:** 2026-12-08
- **Amends:** [ADR 0015](0015-browser-paired-web-authentication.md) and
  [ADR 0020](0020-mandatory-verified-email-authentication-and-recovery.md): a BrowserLoginPairing
  can be held by the Fidy app as well as the browser, the app carries the resulting WebSession as a
  bearer, and Apple becomes a third ProviderCredential issuer.

Fidy ships native iOS and Android apps. Google or Microsoft login only proves provider-account
control; every canonical operation still needs Fidy's own authority, which today exists only as the
host-only `__Host-fidy_session` cookie. A native app cannot hold that cookie, a PAT is a grant for a
User-owned agent without Consent or erasure management, and a separate app session kind would
duplicate WebSession's lifetime, freshness, revocation and Consent rules. Apple guideline 4.8
requires a privacy-preserving login next to Google on iOS.

## Decision

- **One session, two carriers.** The app holds the same WebSession the browser does. The browser
  carries it as the host-only cookie; the app carries it as `Authorization: Bearer` and keeps it in
  the iOS Keychain or Android Keystore, never in plain app storage or logs. The server resolves both
  carriers through the same digest lookup, lifetime, freshness, revocation, erasure fence and Consent
  checks. Browser-only routes (payment enrollment, ADR 0059) keep requiring the exact origin and the
  cookie.
- **Login is the existing pairing.** The app creates the BrowserLoginPairing and keeps its private
  verifier. Google, Microsoft and Apple open in the system authentication session (Apple's native
  sheet on iOS) and return to the app through a verified universal link or App Link. WhatsApp
  approval approves the same pairing. The app redeems the approved pairing with its verifier and
  receives the bearer once. Provider callbacks still never mint a session. Signup in the app shows
  the onboarding Consent disclosure, as on the web.
- **Logout and revocation are server-side.** Logout revokes the WebSession and erases the stored
  bearer; revoke-all, erasure and Consent withdrawal end app sessions exactly like browser sessions.
- **Biometric unlock is optional and local.** After a login or signup the app offers Face ID or
  fingerprint protection of the stored bearer, until the User declines it on that phone. It gates
  the device copy only, is never authority, and never replaces login when the WebSession expires or
  is revoked. Logging out is the only use of the bearer before the gate passes, so a User who cannot
  pass it can still end the WebSession. The app hides its contents in the app switcher.
- **Sign in with Apple is a third ProviderCredential issuer, offered on iOS and the web.** It binds
  by Apple issuer and subject like Google and Microsoft. Apple's private relay address is acceptable
  because email is never identity. Android does not offer it. Apple's server notifications for
  revoked consent or a deleted Apple account retire the ProviderCredential, and Fidy erasure revokes
  the User's Apple tokens as Apple requires.
- **The app is a first-party client, not a User-owned agent.** It never uses a PAT or an
  OAuthConnection, and PAT, CLI pairing and OAuth management stay on the web. Those operations, email
  replacement and BackupRecoveryCode rotation declare the browser as their only WebSession carrier.

## Consequences

- WebSession is no longer browser-only; the glossary defines it with both carriers.
- A stolen device bearer is a full WebSession until it expires or is revoked, so device storage and
  the optional biometric gate are the only local protections.
- The server accepts a second carrier and must keep origin-bound browser routes cookie-only.
