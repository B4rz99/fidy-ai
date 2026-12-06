# Evidence-backed notification interpretation

- **Amended:** 2026-12-01 by [ADR 0064](0064-whatsapp-first-onboarding-and-email-capture.md): emails without a deterministic format get a model fallback over model-safe text.

Notification-email interpretation uses one deterministic, in-process interface over bounded email
content and captured interpretation context. Independently authored, evidence-backed format modules
are discovered at build time into a generated static catalog; callers do not supply format lists,
maintain global format unions, or dispatch by institution. This chooses authoring locality without
runtime plugin loading or a generic institution framework, over handwritten registration and an
explicit growing decision tree.

Each format owns an immutable id/revision, required structural anchors, recognition, interpretation,
and fixtures. Shared mechanics own bounded inert HTML parsing, candidate lookup, ambiguity handling,
validation, and safe result projection. Unknown, ambiguous, unsafe, over-budget, and unsupported
image-only financial material becomes NeedsReview without raw-email model fallback. Recognition
selects interpretation rules; it never authenticates a bank or establishes User authority. Neither
first-match ordering nor dropping an invalid competing format may manufacture a unique match.

The first supported formats are the DAVIbank card notification, BBVA PSE notification, and RappiCard
purchase notification documented in [the evidence note](https://github.com/B4rz99/fidy-ai/blob/8ddab8fedb4f8e62837017f99f0484ca065bd80a/docs/research/notification-email-format-evidence.md).
For those recognized revisions, missing Currency or a bare `$` means COP under an explicit format
rule; explicit unambiguous Currency takes precedence and conflicting/unsupported Currency goes to
review. This deliberately replaces explicit-Currency-only email extraction for these formats, not
for arbitrary emails or statements. Capture retains Currency basis and interpretation revision with
immutable SourceAttestation evidence, along with approved safe account hints. Transaction facts do
not acquire account identity.

Complete financial identifiers must not enter any model context, including downstream categorization;
removing the raw-email model alone is insufficient. Raw IngestSample retention remains separately
bounded and purpose-specific. No historical SourceAttestation is rewritten. Initial implementation
scope excludes statement hint capture, encrypted PDFs, automatic linking, and User questions; #438
must not be closed as fully satisfied while its original statement requirements remain deferred.

Build generation and freshness/collision checks replace manual registration. Financial extraction
remains ordinary reviewed TypeScript, not a speculative template language. New formats still require
evidence, adversarial fixtures, review, and deployment. Shared interpretation changes require a new
revision; generated discovery removes central editing, not the cost of maintaining formats.

Capture freezes ServiceMarket, locale and time zone when admitting the evidence. Card suffix and
account suffix occupy separate namespaces even when the digits match. Account-like hints and
explicit product labels may be retained as partial evidence. They establish neither account
identity nor a Transaction match. Capture establishes that a label came from an admissible bounded
field before applying the formatting codec.

Recognition nominates a candidate and never authorizes incomplete or conflicting evidence.
Parse bounded inert HTML with no execution or fetching. Overflow or potentially hidden content
makes recognition unavailable. Truncation could falsely yield a unique match. Numeric and date
parsing use the evidenced format revision and captured historical zone. Match normalization
does not rewrite retained financial fields.

The email catalog is produced by `apps/server/tools/email-formats/generate-runtime.ts` and
checked for freshness by the Workspace Gate. Its checked-in private catalog excludes fixtures.
Synthetic fixtures represent the structure under test and use fictional transaction or personal
values. They do not serve as byte-for-byte records of received mail.

Only a deterministic allowlisted versioned structural transform can produce long-lived
retained evidence. It includes no original text, variable HTML names or attributes, URLs,
dimensions or content-dependent lengths. Human-reviewed publication reserves the exact
placeholder and checks its independent marker after reservation. Withdrawal fences any
late write before the owner can release its writer. Retry revalidates the original grammar
and digest. Malformed publication follows the same withdrawal boundary.
