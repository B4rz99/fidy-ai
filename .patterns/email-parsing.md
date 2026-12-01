# Email MIME parsing

Use for forwarded Email admission, queued reprocessing, and retained original material.
Selected source is the integrity-locked `postal-mime@4.2.1` package:
`node_modules/postal-mime/src/{postal-mime,mime-node,types}.ts` and its published ESM build.
Import `PostalMime` from `postal-mime`; the package owns its build paths and type declarations.

## Bound hostile input before parsing

The native Email Worker refuses every delivery while `EMAIL_INTAKE` is disabled. Otherwise the
receipt path resolves only an approved envelope recipient, collects at most 1 MiB of raw bytes and,
before any retention, requires Automatic forwarding, a Gmail forwarding verification or a Manual
forward. Automatic forwarding and Gmail verification need the sender's own DKIM signature, verified
in Fidy from the raw bytes and a DNS-over-HTTPS key lookup; upstream `Authentication-Results` and
similar headers are never trusted. A Manual forward's quoted original sender does not establish
institution authenticity. MIME From/To headers, display names and the parsed OTP-Token header do not establish User
identity, mailbox verification, or permission to execute Work. Parser errors remain closed refusals;
raw input, parser messages and financial content never enter diagnostics.

Admission and queued processing both supply these parser limits:

```ts
PostalMime.parse(bytes, {
  maxHeadersSize: 16_384,
  maxNestingDepth: 8,
  maxRfc822NestingDepth: 0,
});
```

The header budget is shared across MIME parts, and each header line costs at least 64 bytes.
This prevents many short headers or many individually small parts from bypassing the budget.
The upstream part-count limit also bounds wide messages. With inline RFC822 parsing disabled,
forwarded messages remain attachments. Admission reads only the text and HTML parts; attachments
and inline images are ignored, never interpreted or stored separately, though the retained raw
original still contains their bytes.

Queued processing verifies the retained raw-byte digest and repeats MIME validation. An earlier
successful admission does not authorize changed bytes or attachment processing; DKIM is not
re-verified there because the digest binds the admitted bytes. Retain the raw
message bytes as evidence; decoded text and HTML are projections, not replacements for the original.

## Parsed fields remain untrusted

Version 3 changed duplicate single-value headers to first-wins, retained unfolded header whitespace,
and restored document order for recipient fields. Callers use structured fields, not raw header
whitespace. Address groups remain distinct from individual mailboxes. Version 4 widened attachment
disposition types to the actual supplied token; never select or trust an attachment by its
filename, disposition or MIME claim.

HTML is decoded but not sanitized. Retained original material is a bounded, no-store, browser-owner
read; never serve the original as active HTML or disclose it to another User or an agent.

## Test seam

[Forwarded Email integration tests](../apps/server/cloudflare/ingestion/native-email.test.ts)
exercise the real parser with native Durable Object SQLite and R2: encoded multipart capture and replay, exact raw evidence,
legacy charset decoding, original-material User isolation and aggregate header limits. The
[Automatic forwarding tests](../apps/server/cloudflare/ingestion/automatic-forwarding.test.ts) sign raw
messages with generated DKIM keys and fake only the key lookup, Google's confirmation link and Kapso.
The Email interpretation suite separately checks canonical extraction and unsupported-content behavior.
