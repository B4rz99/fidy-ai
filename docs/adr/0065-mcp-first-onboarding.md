# MCP-first onboarding

- **Status:** Accepted
- **Date:** 2026-12-06
- **Amends:** [ADR 0033](0033-hosted-mcp-and-oauth-agent-grants.md) (which canonical operations need
  agent confirmation, grant defaults and launch scope) and
  [ADR 0064](0064-whatsapp-first-onboarding-and-email-capture.md) (Notices are no longer
  WhatsApp-only and onboarding steps are decided per User, not per channel).

A person who connects their own agent to Fidy must be able to install, sign up and record an
expense without leaving that agent for more than one browser screen. They should then see their
agent set up automatic email capture for them. Today a new person lands on a login page that
defaults to sign-in. They get `read` only, so they can't record anything. After connecting, every
onboarding message is a WhatsApp Notice they never receive. The Claude app has no native
confirmation (MCP elicitation), so ADR 0033 refuses every sensitive operation there, including
ordinary Corrections.

## Decision

- **Remote MCP with OAuth stays the only agent path.** It is the MCP authorization standard, works
  across the Claude app, ChatGPT, Claude Code and Codex, and never shows the person a credential.
  Installing means a listing in Claude's directory, as an MCP connector, and in the ChatGPT and Codex
  plugin directory, as a plugin containing only the MCP server.
  Pasting `https://api.fidyapp.com/mcp` and the CLI commands remain fallbacks.
- **Signup happens inside the OAuth review screen.** An unknown visitor sees the client's claimed
  name, the requested permissions and duration, the onboarding Consent disclosure and the Google or
  Microsoft buttons on one screen. Choosing a provider after accepting Consent creates the User,
  ConsentRecord, TrialPeriod, ProviderCredential and OAuthConnection, then returns to the client.
  A signed-in returning User sees the same screen without the Consent box. A signed-out visitor
  always sees it, because the server cannot know before provider sign-in whether the visitor already
  has a processing grant. When the provider-verified approval turns out to belong to an existing
  User, no new processing grant is recorded: their earlier grant stands, and only a first-time
  signup writes the `processing_grant` ConsentRecord. The BackupRecoveryCode is deferred to the
  first web access, as for WhatsApp-only Users.
- **Grant defaults.** The review preselects `read write`; `dashboard` stays opt-in. The default
  OAuthConnection lifetime is 365 days (7/30/90 remain selectable). A Notice warns before
  expiry and links to reconnect.
- **OAuth approval retry (2026-12-07).** The web review sends every approval to one
  `POST /web/oauth/connect` seam. oauth-agents owns the approval transaction: the Directory claim
  assigns one stable connection id for the User and review request, only the authorization-code
  digest crosses the Directory hop, and the User Store write inserts the connection once or rotates
  only an unconsumed code. A repeated approval therefore returns the same connection with a fresh
  code; after exchange the same approval is refused rather than re-armed. Concurrent retries carry a
  per-review generation and only the highest generation remains exchangeable. When withdrawn
  processing Consent is already inactive, the typed `consent_withdrawn` refusal happens before the
  Directory claim and leaves no connection, route or ConsentRecord. A withdrawal racing after that
  pre-claim check is refused inside the approval transaction, leaving no connection or ConsentRecord;
  the claimed review and its unexchangeable code route lapse with the review.
- **Agent confirmation is narrowed to what an agent cannot undo.** The operations that keep it:
  - deletions: `deleteTransaction`, `deleteBudget`, `deleteKeywordRule`, `forget`;
  - `abandonStatementSubmission`;
  - `updateReminderSchedule`, which opts into proactive messages;
  - account security: `approvePairing`, `revokePAT`, `revokeAllPATs`;
  - an atomic batch only when it contains one of these.

  Corrections, NeedsReview resolution, Memory revision, Budget, keyword-rule, recurring and
  Dashboard edits, and InsightEvent state no longer require it. On hosts without native
  confirmation the confirmed set is refused with a pointer to the web app. MCP Apps confirmation is
  a possible later upgrade, under the same client-asserted trust ADR 0033 accepted in #1564.

- **Agents learn Fidy from the server, not from a skill.** The MCP server publishes `instructions`
  at initialize, generated from the canonical declarations. A canonical onboarding query returns the
  User's current step with SuggestedOperations, and the hosted agent uses the same query. Tools stay
  one per canonical operation. Code mode is rejected for now: Fidy is one bounded domain whose
  heavy reads already run on the server, and running model-written programs would add a sandbox
  trust boundary and break ADR 0033's binding of one confirmation to one exact operation or batch.
  The Skills extension is deferred because almost no host supports it. Skills bundled in Claude or
  ChatGPT plugins are also left out at launch, even though those plugins install in one click: a
  skill is static and re-reviewed with every change, while the server's guidance is live, specific
  to each User and reaches Users who connect by URL. Add a generated skill only if the host checks
  show agents failing a step despite the `instructions`.
- **Tool annotations satisfy both directories from the canonical policy.** Every MCP tool carries
  a `title` derived from its operation, `readOnlyHint` on queries, and `openWorldHint: false`
  because canonical tools close over the User's own Fidy data rather than an open world of
  external entities. `destructiveHint` follows Claude's definition — set on every tool that
  modifies or deletes User data — which is a superset of OpenAI's deleting, overwriting or
  irreversible effects, so one derived value satisfies both directories.
- **Activation and onboarding steps are channel-independent.** Activation is the first Transaction,
  whichever client wrote it. The onboarding owner decides steps from the User's facts: a User with a
  ProviderCredential gets no linking reminder, and a User without a WhatsAppIdentity gets no
  next-day WhatsApp offer.
- **The agent sets up email capture.** After Activation the agent offers automatic capture and asks
  before touching the User's mail settings. One canonical setup query returns the Forwarding address,
  the exact Gmail filter for the current supported senders, the steps and the live status. The
  status runs from not started, to forwarding verification confirmed, to first automatic capture.
  The public Gmail guide is generated from the same facts. After creating the filter, the agent
  makes a Manual forward of the latest bank email and tells the User it tested capture and it works.
  When the supported senders change, a Notice tells the agent to update the filter.
- **Email-capture refusal scope (2026-12-07).** Declining the email-capture offer is
  conversation-scoped and agent-reported: the agent passes `emailCapture=declined` on a later
  onboarding query, and Fidy does not persist the refusal as a User fact.
- **A Notice is one record that isn't tied to a channel.** WhatsApp delivers it at most once, and
  the User's agents read it through a canonical query. A Notice seen through any channel is no longer
  new anywhere: WhatsApp delivery marks it seen, and WhatsApp skips a Notice an agent showed before
  its send started. While Notices are unread, responses carry a SuggestedOperation to read them.
  MCP Events (Beta, unsupported by every Claude surface) may later deliver the same stream.
- **Notice acknowledgement (2026-12-07).** Agents acknowledge Notices explicitly with
  `notices.markNoticesSeen`; `notices.listNotices` stays a pure query and never marks them seen.
  The acknowledgement is a mutation available to the `read` capability because an agent acknowledging
  what it showed is part of reading and changes no financial data. Keeping it a mutation preserves an
  honest `readOnlyHint` for directory review, while the explicit call is the agent's assertion that it
  showed the Notice to the User. An unacknowledged Notice is still delivered on WhatsApp when that
  channel is available: duplication is preferable to losing the Notice.
- **After the TrialPeriod**, `paywall_required` and `quota_exhausted` responses carry the upgrade
  destination, and agents get a Notice before the TrialPeriod ends. Payment stays in the browser
  (ADR 0059).
- **Launch.** This work closes ADR 0033's remaining production onboarding and launch gates.
- **Reviewer sign-in (2026-12-07).** Directory reviewers sign in with a dedicated Google Workspace
  reviewer identity linked to one User holding synthetic sample data, provisioned and re-seeded by
  an operator through the existing signup and canonical operations. No new sign-in code path is
  added for reviewers: a dedicated test-only authentication path would weaken the account-security
  boundary of SECURITY_STANDARDS.md for a purely operational need, and the workspace identity is
  controlled by the operator, so device challenges are resolved inside the operator's own Google
  Workspace administration rather than in the product. The provisioning procedure lives in
  [Reviewer account provisioning](../operations/reviewer-account.md).

## Consequences

- An agent with write access can correct or re-categorize Transactions without a confirmation the
  User sees. Every change remains a recorded, correctable Correction with Audit.
- An agent cannot speak first. A Notice reaches an agent-only User the next time they use their
  agent, or right away if they ask.
- Automatic setup depends on the User's agent being able to operate Gmail; otherwise the agent
  walks the User through the same steps.
