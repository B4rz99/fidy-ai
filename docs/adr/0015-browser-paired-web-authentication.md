# Browser-paired web authentication

- **Status:** Accepted
- **Date:** 2026-08-12
- **Amended:** 2026-12-25
- **Related:** [ADR 0020 Provider authentication and recovery](./0020-mandatory-verified-email-authentication-and-recovery.md)

[ADR 0041](0041-per-user-durable-object-storage-direction.md#one-shared-lookup-object)
places unbound attempts in Directory and permanently hands completion to the destination User.
Browser Login remains the sole session issuer. Exact proof consumption and same-User ready-pairing
supersession remain atomic inside that User.

## Context

A login link sent through WhatsApp or email is a bearer-equivalent Secret until redemption. Hiding
it behind a provider button keeps it out of visible Transcript text but still exposes it to provider
telemetry, previews, and scanners. An existing User can authenticate through their ProviderCredential,
an established WhatsAppIdentity, an independently established optional VerifiedEmailCredential, or a
tracked SupportRecoveryCase backed by their pre-issued BackupRecoveryCode. Provider contact email
creates no mailbox authority. None should become a parallel web-session mechanism or
transport the browser's complete proof.

## Decision

Web login is browser-initiated pairing at the stable web entry `https://app.fidyapp.com/auth/pair`, not a
provider-delivered magic link. This supersedes only ADR 0002's former `/auth/magic` entry. The browser
obtains and retains a high-entropy private verifier and displays a short-lived public user code. A
User may approve the pairing through their verified WhatsApp association, prove their
VerifiedEmailCredential through a direct first-party form for ordinary login or recovery, or give
support the public pairing reference plus the pre-issued BackupRecoveryCode. The private verifier
never leaves the browser, and no public reference or second-channel proof can establish a session by
itself. Pairing expires after ten minutes, succeeds once, and puts no private verifier, session
bearer, or authentication proof in chat, Transcript, model context, URLs, provider payloads, logs,
analytics, or recoverable storage.

The browser-login shell owns the unbound challenge and its lifecycle. Anonymous start admission and
insertion are one database transaction. Each approval authority invokes Browser Login's published
approval operation:

- Provider Authentication verifies the established ProviderCredential and approves the pairing for
  its stable User; no email code or WhatsApp association is required for returning provider login.
- WhatsApp approval takes two messages. Sending the public code only asks Fidy for a confirmation:
  Fidy answers with three two-digit numbers as reply buttons, in an order drawn at random for each
  request, and only the starting browser or app shows which one matches. Tapping the matching number
  approves the pairing for the UserId of the resolved WhatsAppIdentity; tapping another number ends
  the pairing.
- Email authentication verifies a short-lived purpose-bound proof for the existing
  VerifiedEmailCredential and the live pairing private verifier before approval.
- Support recovery verifies the digest-only BackupRecoveryCode through an authenticated operator CLI
  and records a tracked append-only decision before approval.

Approval binds the existing stable UserId, supersedes that User's older ready pairing, and cannot
create a User, replace VerifiedEmailCredential, or modify WhatsAppIdentity. The browser polls with
its private verifier, and Browser Login remains the only module that creates the WebSession. A User
whose onboarding Consent is explicitly revoked may still authenticate to reach Fidy-owned
re-consent and data-rights surfaces; ordinary canonical work remains blocked until re-consent.

A fresh browser pairing is sufficient for security-sensitive web actions, including PAT issuance and
credential replacement. CLI PATPairing review and explicit approval instead accept an existing live WebSession, rechecking ownership, revocation and both session deadlines atomically at approval. This exception does not change manual PAT issuance, recovery or OAuthConnection approval freshness. The MVP does not require a passkey. This accepts control of one previously
established User proof together with the independent browser verifier under the launch threat model;
surviving a total Kapso, Meta, or Resend compromise remains out of scope.

## Rejected alternatives

- **WhatsApp or email magic link:** rejected because the provider would transport a
  bearer-equivalent Secret.
- **Public code, email proof, or backup code as the complete browser proof:** rejected because an
  observer could establish a session without the initiating browser.
- **Email-specific or recovery-specific WebSession:** rejected because either would duplicate
  session issuance, revocation, and freshness semantics.
- **A newly supplied email or phone during recovery:** rejected because it proves no relationship to
  the existing User.
- **Approving from the WhatsApp message alone, or from one «Confirmar» button:** rejected because a
  person tricked into sending the prefilled message, or into tapping without reading, would sign in
  whoever started the pairing. Only the screen that started it shows which number matches. A guess
  still succeeds one time in three, and whoever started the pairing knows the number at once, so
  they can tell the person which one to tap.
- **Mandatory passkey:** deferred because it adds another enrollment and recovery lifecycle beyond
  the MVP threat model.

The public pairing and redemption endpoints normalize malformed, foreign, and terminal inputs to
the same closed refusal. Polling cadence is surfaced through Retry-After. A valid proof before
approval returns a pending response. Successful redemption discloses the bearer through the
host-only WebSession cookie and carries no bearer or User payload.

One browser loop polls and redeems a pairing. Accepting an email code also clears the pairing's last
poll time, so that loop redeems as soon as the acceptance answer arrives instead of at its next
poll. It still waits out a limit the server stated. When the acceptance answer is lost, the next
ordinary poll finishes the login. The browser learns of a WhatsApp or support approval only by
polling, so the cadence still applies there.

Session-only checks can establish current credential state for privacy and legal receipt reads
after Processing Consent withdrawal. They do not establish current Consent. First-document
receipt lookup resolves the same live credential and observed state in one snapshot. Historical
ownership remains available for accountability. Pairing pruning keeps references from retained
sessions even after expiry or revocation.

Browser proof consumption is single-use and atomic with the exact session issuance. Native
registration precedes the local commit. A lost acknowledgment can follow a successful commit
and cannot establish that another issuance is safe. Repeating the same proof is safe because it can
never issue again: the browser checks for its new WebSession before it polls on, and the Fidy app,
whose bearer is disclosed once, polls on with the same pairing and needs a new one only if it is then
refused. It reports that refusal as unavailable for a provider, whose approval may have created a
User, and as refused for WhatsApp. Approval ordering uses the owner's strict row order. Retired pairing references remain
available for erasure alone.
