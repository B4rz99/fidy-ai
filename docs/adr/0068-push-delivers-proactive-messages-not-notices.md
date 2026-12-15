# Push delivers proactive messages, not Notices

- **Status:** Accepted
- **Date:** 2026-12-08
- **Amends:** [ADR 0065](0065-mcp-first-onboarding.md): the Fidy app is another reader of the one
  Notice record and its seen state.

The Fidy app adds push. A Notice belongs where the User's conversation is: WhatsApp sends it there,
the User's own agents read it through the canonical query, and the app's hosted agent can show it
in the chat. Pushing Notices would duplicate what those surfaces already show. Push is only useful
when the User is on no Fidy surface and something time-bound needs attention, which today means the
proactive messages: the reminders and the weekly summary.

## Decision

- **Notices are never pushed.** The app's hosted agent shows unread Notices in its chat through the
  same canonical query agents use. A Notice seen in the app, WhatsApp or an agent, MCP included, is
  no longer new anywhere.
- **Push delivers proactive messages only,** under each message's existing Consent decision and the
  OS permission. A User with a PushRegistration and a WhatsAppIdentity chooses push or WhatsApp per
  proactive message type, so nothing arrives twice; an app-only User receives them by push.
- **A PushRegistration is one signed-in app install with OS push permission.** The app registers its
  device token under its WebSession and removes it at logout. WebSession revocation, a provider
  report that the token is invalid, and erasure retire it.
- **Push goes through Expo's push service.** The payload carries the message text and opens the
  related screen when tapped, so Expo, Apple and Google process that text and are listed in the
  Consent disclosure.

## Consequences

- Proactive message delivery chooses a channel per User and message type.
- A User who disables push permission or logs out of every install falls back to WhatsApp, or gets
  no proactive message when they have no WhatsAppIdentity.
