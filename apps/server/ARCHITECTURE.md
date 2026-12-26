# Server architecture

`apps/server` owns Fidy's domain model, canonical API and server-side execution. Read the repository
[architecture](../../ARCHITECTURE.md) for system topology and cross-application boundaries.

## 1. Application shape

| Area                | Responsibility                                                                    |
| ------------------- | --------------------------------------------------------------------------------- |
| `src/<slice>/`      | Slice-major pure decisions, declarations, application interface, internals, tests |
| `src/api.ts`        | The canonical API assembly                                                        |
| `src/workers/`      | Worker entrypoints                                                                |
| `src/kernel/`       | Money, product context and time                                                   |
| `src/test-support/` | Shared test harnesses and fixtures                                                |
| `contracts/`        | Generated public-contract artifacts                                               |
| `src/client.ts`     | Browser/CLI-safe declaration publication                                          |

`@fidy/server/money` publishes Money values, exact arithmetic and the one locale formatter the web
and mobile apps render amounts with, so an exact amount reads the same on every client.

Public ingress owns edge HTTP policy. Private Core composes each transport and routes User data to its named SQLite Durable Object. Directory, Pricing, Maintenance and Erasure hold their own shared state. Infrastructure supplies bindings and resources. Domain policy stays with its server owner.

Every Vitest suite loads `src/test-support/egress-guard.setup.ts`, and tests construct Miniflare
through `src/test-support/local-runtime.ts`. A request that would leave the machine fails the test,
whether it comes from the test process, a followed redirect, a WebSocket dispatch, a Worker without
a fixture outbound service or a child process, which runs behind a local proxy that refuses it.

## 2. Ownership and privacy

A slice owns its data and invariants; a process coordinates slices through their interfaces. Pure
files are independent of slice interfaces and native adapters. A slice's `internal/` directories
are importable only from that slice; every other production file in the slice is part of its
interface, and an interface file may re-export a private value. Private storage and provider
representations stay behind that interface. Worker entrypoints live in `src/workers/` and are roots:
nothing imports them. Only Worker entries themselves, tests and test fixtures that boot a Worker,
and the deployment configuration may name an entrypoint.

| Domain area                  | Ownership                                                                     |
| ---------------------------- | ----------------------------------------------------------------------------- |
| Identity and access          | Stable User identity, authentication, browser sessions, PATs and OAuth grants |
| Consent and privacy          | Permission, disclosure evidence, accountability and cross-owner erasure       |
| Financial records            | Transactions, Corrections, Reconciliation, source evidence and Categories     |
| Financial views and planning | Budgets, Dashboard, Recurring detection, planning and Insights                |
| Ingestion and Connections    | Material interpretation and review; institution authorization and lifecycle   |
| Subscription and admission   | Billing, derived AccessTier, commercial allowances and resource protection    |
| Hosted interaction           | Agent Sessions, Turns and conversation; Memory; channel routing and delivery  |

Transactions owns effective financial facts. Financial views and planning consume those published
facts rather than duplicating their selection rules. Shared persistence has an explicit owner;
consumers retain their own domain policy. See [slice ownership](../../docs/adr/0003-layer-major-core-shell-and-slice-ownership.md)
and [one privacy rule](../../docs/adr/0070-one-privacy-rule-and-a-slice-major-server-tree.md).

## 3. Canonical contracts and execution

One API assembly supplies operation discovery, typed clients, HTTP, MCP and hosted tools. Canonical
policy determines caller capabilities and confirmation requirements; execution invokes the owning
behavior. Queries are observational. Individual and atomic-batch mutations share the same guarded
mutation boundary. Dedicated browser and proof transports retain separate authority.

### Hosted MCP and OAuth development authority

MCP exposes canonical capabilities through separately identifiable OAuthConnections. It shares
owner behavior, Consent, accounting and Audit with other clients. OAuth approval and sensitive-action
confirmation remain distinct from browser-session and PAT authority. Protocol details belong in
[the MCP feature](./src/mcp/FEATURE.md) and [ADR 0033](../../docs/adr/0033-hosted-mcp-and-oauth-agent-grants.md).

## 4. Subject, proof, and provider boundaries

Protected work carries a stable User and rechecks current authority at the action boundary. Provider
identifiers, transport messages and coordination keys supply context, not reusable permission.
Authentication, Consent and channel routing have separate owners. Privacy controls remain reachable
after Processing Consent withdrawal or commercial expiry.

Provider adapters implement bounded contracts for inference, messaging, authentication, payments
and institution access. Hosted inference uses OpenAI behind a provider-neutral interface. Forwarded
email admission follows the ingestion-owned supported-sender list; a Manual forward is admitted by its quoted original sender without signature proof; Automatic forwarding and
Gmail forwarding verification require the sender's DKIM signature, verified by Fidy through the
DKIM public-key lookup provider (ADR 0064).
Retained-work processing and erasure remain separate capabilities.

## 5. State and atomicity

Browser Transaction history follows the mounted session digest through the shared Directory to its
UserStore. The UserStore checks its namespace identity, local credential, Consent and erasure fence,
then materializes the financial page, standing and Audit in one SQLite transaction. See
[per-User storage](../../docs/adr/0041-per-user-durable-object-storage-direction.md).

Browser and PAT Budget operations follow the credential through the Directory to the UserStore.
Budget changes commit their monthly plan, group Currency, accounting, Audit and eligible retry
receipt in the same local transaction. Budget status reads combine inherited caps and the
Transaction owner's Effective Transactions in one snapshot. Only outflows in the matching Category
and Currency count toward a cap.

Browser and PAT Dashboard operations use the same Directory routing. Each view reads the Dashboard
document, User calendar, Effective Transaction lists and Budget caps in the SQLite transaction
that commits its Audit. Capture, Correction, linked SourceAttestations and Reconciliation update
the effective leaves and their exact per-Currency minute and day contributions in the financial
write. A failed write or incomplete projection withholds the view.

Browser and PAT Recurring reads and edits use the same UserStore. Its planning ledger keeps
individual plan revisions, exceptions and fulfillments. The workspace selects effective financial
facts and plan history in one transaction. Historical series evaluation advances through bounded
User-local checkpoints under current Processing Consent. Financial changes invalidate the observed
revision and schedule discovery within an hour. The User alarm advances due evaluation.
Maintenance checks the retained revision and repairs the alarm when needed.

WebSession, PAT, OAuth MCP and hosted Turns compose eligible mutations from one initial UserStore
snapshot. Each child keeps its authority, tier and conflicting-target checks. Guarded writes,
per-child accountability and the batch result share one commit. PAT and app WebSession replay uses the
original 24-hour window and rechecks current authority. Raw one-time credential results stay out of
retained response bodies. Hosted confirmation binds ordered child effects and revisions to the
original Session. The confirming Turn records each child outcome with the parent tool call.

The Core minute Cron calls Maintenance to inspect overdue User and Directory work and check Pricing
and independent Erasure. A durable Maintenance reservation precedes registered User work. The
User retains the intent and its native alarm executes the continuation. A private check repairs the
earliest required alarm and returns the next deadline. Maintenance advances only the reservation
that the check inspected and reports interrupted or unanswered checks as unknown. A repaired alarm and
a confirmed domain outcome have separate evidence. A probe whose cancellation cannot settle
stops the tick. Maintenance flushes its progress before resetting the object to release outstanding
I/O. A stalled shared owner runs after the User page budget on the next tick. A stalled User
restores shared-owner priority.

The Directory reserves a Wompi environment and billing reference, a WhatsApp business endpoint
and delivery correlation, or a forwarding local part at the `fidymail.com` Forwarding address
domain. Each route names one User and one retained operation. The route must exist before a
charge, message send, or forwarding-address disclosure. The Email Worker refuses unsupported
senders before any receipt, capacity claim or R2 write.
An unknown WhatsApp caller's pending Consent exchange stays in the Directory until the explicit
«Acepto» decision reserves its identity route. The new User then commits its ConsentRecord,
TrialPeriod and WhatsAppIdentity in one transaction before the Directory establishes the route.
Linking Google or Microsoft later reserves the provider and recovery routes for the session's User in
the Directory, commits the ProviderCredential and BackupRecoveryCode in one User transaction, then
establishes the routes; a failed commit releases the reservation. While the User has no
ProviderCredential, the application session context reports it.

Onboarding, WhatsApp connection and email-capture announcements are Notices from one closed set:
the welcome, the WhatsApp connection, the Forwarding address, a Manual forward outcome, an
unsupported-sender explanation, the Gmail forwarding verification and the trial-end linking
reminder. The next-day onboarding offer, the weekly summary and the reminders are proactive
messages outside that set; Insights delivers them with their own Consent decision, caps and
retries. The owner of the
fact stages the Notice in the same SQLite transaction through the WhatsApp slice's `stageNotice`;
staging is idempotent per User, kind and natural key and enforces the daily caps (three
unsupported-sender explanations, five Gmail verifications). The User's alarm delivers due Notices
before it offers a Turn answer; answers that mention a Notice do not depend on that order.
Delivery waits for the User's established WhatsApp route in the Directory, charges shared and
User spend, records delivery evidence and starts the send in one transaction that rechecks
Consent, erasure and the 24-hour window. A failure before the start is logged and retried until the
Notice expires; a started send is never repeated, so ambiguous and rejected sends are final. Window
text outside the 24-hour window is dropped and logged. The Gmail verification and the linking
reminder use the approved templates of the single `NOTICE_TEMPLATES_JSON` configuration; the
linking reminder waits for the last three days of the TrialPeriod and the delivery window, and is
withdrawn when a ProviderCredential was linked or a paid Subscription is active, because payment is
web-only and that User already saw the linking prompt. Signup replies to an unknown caller are not
Notices; they answer that caller's message directly.
A WhatsApp login confirmation is not a Notice either. The Directory decides an approval message and a
tapped number before any onboarding admission, holds the request in `channel_confirmations`, and asks
the User Store to approve only after the matching tap; onboarding's WhatsApp ingress sends the three
numbers, the result, or an answer to wait when the User asks too often. Each request charges a
window of ten minutes per User and the global WhatsApp send window, and allows one result message.
With five charges in the User's window the next message is charged too but only answers to wait; with
six, or once the global window is full, nothing is sent. A redelivered request that got its numbers
and a redelivered tap send nothing again; any other redelivery is a new message to these windows.
One onboarding owner answers every WhatsApp caller and decides the welcome, Activation, the email
offer, the next-day offer and the trial-end reminder. It changes other owners' data only through
their published operations (Directory routes, Identity's User and WhatsAppIdentity writes, Consent's
grant statement, the web-session lookup) and reads routes, forwarding standing, ProviderCredentials
and paid Subscriptions through owner-published readings; it reads the User row and erasure requests
directly, as other User Store owners do. An «Acepto» for a signup exchange whose disclosure revision
changed or that expired gets a fresh invitation, and a definitive User refusal releases the reserved
route. A web-created User connects WhatsApp with a one-time code: the Directory holds the code's
digest for 10 minutes, the caller who sends it gets the WhatsApp connection disclosure, and after
«Acepto» the issuing web session confirms the masked number. A caller whose phone number WhatsApp
withholds is refused; an «Acepto» on an expired or revised connection exchange gets an expiry reply,
never a signup invitation; a decline, an already-routed caller and a withheld number reach the web
standing. The Directory then reserves the route, the User attaches the
WhatsAppIdentity, its ConsentRecord and the WhatsApp connection Notice in one transaction, and the
Directory establishes the route; "No soy yo", expiry or a failed commit release the reservation. A
caller that already has a route is refused, never merged.
The Transaction writer records Activation through the onboarding owner in the same SQLite
transaction as the User's first Transaction. The first
committed WhatsApp answer after Activation asks once about email capture, and every forwarding
enablement, direct, single or in a batch, stages the Forwarding address as its own Notice inside the
ingestion commit. Each forwarded Email receipt records whether it arrived as a Manual forward or Automatic
forwarding; only a Manual forward gets a Notice with its capture or NeedsReview outcome.
Email capture is one ingestion module entered only through the Email Worker's reception, the User's
private arrival and work hops, and the User alarm. A capture whose direction, Money, minute and
Counterparty match an earlier accepted Email capture of the User links that Transaction as a
duplicate before any categorization, instead of creating another. A signed bank email Fidy cannot
read becomes a NeedsReviewItem. A
Manual forward from an unsupported sender is refused unretained; its explanation is one Notice per
email digest, at most three a day, and the digest expires after a day. A Gmail forwarding
verification is confirmed with Google only while the User has a Notice slot left for that day, and
one of five daily confirmation requests is reserved atomically before Google is asked. A day after
Activation, inside the delivery window and while no other disclosure is unanswered, the User
enqueues the existing proactivity disclosure for the weekly summary once an Automatic forwarding
receipt exists, otherwise for the daily reminder; each keeps its own Consent decision. An offer the
disclosure limit refuses waits for the next delivery window.

Core verifies provider proof before awaiting durable Queue acceptance. A billing Workflow looks up
the signed Wompi transaction ID and routes its verified reference. The User checks the captured
payment facts and commits settlement, standing, and billing Audit together. The WhatsApp consumer
routes authenticated lifecycle evidence to the named User. The User checks its one-shot send,
portfolio, endpoint, recipient, provider message, and event time before recording the result.
Verified delivery can resume the Agent’s retained Turn or proactive occurrence through its private
User store. In-flight and rejected effects keep their original identity.

The User stages signed WhatsApp statement documents and eligible private Email in its R2 prefix.
User SQLite retains each source identity, digest, original deadline, and processing intent. Queue
messages and Workflow activities carry the User and source IDs. User alarms recover unfinished
stages and remove expired originals and derived material. A forwarded Email's deadline is 90 days
from its first receipt. Erasure must drain the User's statement staging and Email prefixes together
with its SQLite review evidence, materialized rows, and sample candidates.

Forwarded Email capacity is shared in the Directory. It stores up to 10,000 reusable slots with
opaque receipt IDs, generations, original deadlines and outstanding or retained state. At most
1,000 receipts can be outstanding. Before R2 staging the User persists an offered slot and
generation, then claims that exact generation. Repeating an uncertain claim consumes one slot.
The User settles it after committing the processing outcome. Original expiry releases capacity
even before physical cleanup. Directory alarms clear expired receipt IDs and preserve only the
slot generation needed to refuse stale claims.

When disposing of staged Email or erasing a User, fence further local admissions and drain its
private writers. For each local receipt with a capacity slot, send the private Directory
`Release` command with its original slot, generation, receipt ID and expiry. Retry the same
command until acknowledgement before deleting the local receipt. Release also fences an offered
generation whose claim acknowledgement was lost. A stale release preserves the current holder.

Hosted Agent admission can call `retainLocalStatementDocumentOrigin` in its User transaction
before staging a document. The retained message, Session, Turn, occurrence and deadline bind later
statement decisions to that origin. Browser and batch review owners enforce the same boundary.

Eligible Email interpretation can retain a structural IngestSample candidate with its receipt,
revision, market, parser revision, anonymization revision and expiry. Private human review owns
approval. Candidate creation records no approval and the User expires the candidate alongside the
original Email.

Core routes each User read to its named SQLite Durable Object. Credential rechecks, Consent, commercial accounting, applicable Audit, operation receipts and owner changes share the same transaction. A failed read or write aborts its partial accounting. Independent Users have separate SQLite databases. Core validates a truthful authorized result before returning public data.

R2 writes and provider calls cannot join that transaction. Retained intent connects committed state
to external execution; ambiguous outcomes require owner reconciliation. Erasure coordinates owner
cleanup and retains independent custodian observations through the Erasure owner.
See [atomic accountability](../../docs/adr/0029-atomic-batch-accountability-boundaries.md) and
[statement staging](../../docs/adr/0028-statement-bytes-are-staged-outside-atomic-batches.md).

Connections retains each User’s ConnectionAttempts, encrypted grants, Accounts, and Synchronization progress in that User’s SQLite store. Account discovery commits the grant generation and first eligible Synchronization with its recovery alarm. Queue messages and Workflow instances carry the User and job identities. The User claims one read of the captured Account and cursor, releases SQLite during the provider wait, and checks the grant, cursor, registration, erasure standing, and original deadline again before committing a page. The financial owner commits each new institution movement with its source attestation. A unique Account and movement reference prevents a later page from duplicating a Transaction. Recurring admissions check live processing Consent. The deployed institution registry stays closed and the Bancolombia sandbox exposes only its implemented capabilities.

## 6. Hosted execution and delivery

Agent owns hosted context, inference, canonical tool use, confirmation and Turn settlement. Memory
is explicit User-chosen prose; Transcript records retained interactions; CompactedConversation
provides lossy session continuity. Model output never supplies execution authority.

Channels own authenticated routing and delivery evidence. Agent uses that evidence to settle Turns;
provider acceptance alone does not prove visible delivery. Recovery resolves abandoned work using
retained outcomes without replaying uncertain mutations.

One deadline bounds a Turn. Compaction, model rounds and tool calls share it, and its last ten
seconds stay reserved for the reply. A WhatsApp Turn that fails, exhausts the deadline or is found
abandoned receives a fixed reply through ordinary durable delivery. That reply reports a retained
committed mutation without repeating it. The server holds a browser progress read until the Turn
settles or the hold expires; retained state stays authoritative when a wakeup is lost. A document
Turn wakes when its statement settles and rechecks as a backstop.
See [hosted Turn ownership](../../docs/adr/0014-deep-hosted-turn-modules.md)
and [inference](../../docs/adr/0038-openai-hosted-inference.md).

## 7. Background execution and availability

Queues carry bounded identities and facts; Workflows execute durable steps. Owners recheck retained
state on redelivery and retain responsibility for intent, authorization and provider outcomes.
Maintenance composes owner discovery, reconciliation and retention. Post-commit publication speeds
handoff; scheduled recovery handles missed publication. Workflow progress cannot replace domain
state. See [background operations](../../docs/operations/cloudflare-background-work.md).

## Further reading

Feature specifications live beside their owners in `src/<slice>/`.
[ADRs](../../docs/adr/) retain design rationale; [operations](../../docs/operations/) and
[runbooks](../../docs/runbooks/) retain procedures. Test boundaries and security evidence belong in
[coding standards](../../CODING_STANDARDS.md#tests) and
[security standards](../../SECURITY_STANDARDS.md#required-security-evidence).

### Account erasure admission

The mounted browser sends its binding and cookie to the User through the Directory session route.
The User checks freshness in the SQLite transaction that commits the ErasureReference, admitting
session, request time, local admission fence and required handoff alarm. Processing Consent is
independent of this privacy right. A retry from the same still-fresh session receives its original
receipt. A lost handoff leaves the User fenced.

The private Erasure namespace confirms the original admission with the named User before
registering an independent case. Its alarm and the fixed Maintenance watchdog target retain
discovery. The case records separate Directory, Pricing and Maintenance acknowledgements. Each
shared owner preserves its exact barrier and the original operation identities. Directory can
recover a committed or cancelled bootstrap and retains the old identity hold. Pricing reconciles
the original BillingRegistration at the User. Maintenance checks the independent case before
fencing the User lifetime, and requires that case to be Complete before retirement.

A signed WhatsApp status or the original send reply can settle its exact started delivery during
Draining. The disposition stays with the User and cannot start Transcript or reminder work.
A verified Wompi observation can settle an already-issued charge during Draining. The original
Subscription, immutable BillingAttempt and payment evidence stay at the User for settlement.
The fence blocks new collection and renewal admission. Shared Price history remains with Pricing.
After the Directory and Pricing confirm settlement of their exact bound operations, the case records
that acknowledgement before asking the User to seal. Each issued original R2 put has a separate
User-local writer. A returned decision or a positive observation of its random nonce settles the
writer. An absent object leaves it pending. The User drains sample reservations, withdraws unsafe
publications, releases exact forwarded Email capacity slots and settles started provider work.
Connection grants that require revocation stay encrypted at the User until checked cleanup. An
unresolved institution suppression leaves the case Draining.
The independent case takes bounded pages of Resend delivery idempotency keys and original request
times while the User is fenced. Expiration of a mailbox proof still removes the address and proof
at its original deadline. Its opaque delivery attribution survives the handoff until verified
Resend cleanup. Wompi and WhatsApp retain their existing exact callback attribution at Directory.
A claimed Wompi source creation keeps its own disposition through commercial enrollment expiry.

Sealing records the completed drain and five fixed custodian dispositions at the independent
owner. The evidence records known provider use. A missing use observation grants no exemption.
The User deletes bounded pages under its own private Email and statement prefixes, retires live
MCP sessions and clears its native alarm and storage. Only the matching independent case in
Erasing authorizes another purge after a lost reply. A cold, empty User consults the independent
case before allocating a schema. The case enters ExternalPending and records the latest local
erasure time after receiving the purge acknowledgement. That time is the initial lower bound for
the 30-day window. Directory and Pricing may still retain personal data alongside identity holds.
Each shared participant must record the time of its last actual personal-data deletion with the
exact case and return that retained time on retry. On acknowledgement, the independent owner
takes the maximum of that time and `last_erased_at_ms` in the same transaction that records the
participant's cleanup. Completion uses this maximum after all required personal-data cleanup.
Reading a receipt, retrying an acknowledged deletion and retiring deletion metadata leave the
timestamp unchanged.

The dedicated Titular operator can inspect case-bound pages of original Resend delivery keys
and Wompi or WhatsApp callback coordinates while the corresponding custodian is pending.
Custody evidence binds one opaque evidence reference, disposition, recording operator and instant
to the exact User, case and custodian. Positive local use requires verified cleanup. A reviewed
non-applicability decision can resolve a custodian with unknown local use. Cloudflare verification
requires confirmed Directory and Pricing cleanup and 30 days since the latest actual local erasure.

Directory keeps the original identity bindings until the independent case completes. The case then
releases those bindings, retires the matching Maintenance lifetime entry and retains separate
acknowledgements. Directory and Pricing keep the maximum original expiry of removed routes and
registrations. Once those windows close, the independent owner confirms disposal of the barriers
and retired entry before expiring the case and its custody evidence. A later signup reserves a new
UserId under a fresh provider proof.
