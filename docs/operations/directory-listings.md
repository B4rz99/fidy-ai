# Directory listings

Fidy is listed in Claude's directory as an MCP connector and in the ChatGPT and Codex plugin
directory as a plugin containing only the MCP server ([ADR 0065](../adr/0065-mcp-first-onboarding.md)).
This document holds the durable submission material: what each directory requires, the exact
listing values, and the review test cases. Requirements were verified against the official
documentation on 2026-12-07; re-verify before every submission because the portals change:

- Claude: [Submit a connector](https://claude.com/docs/connectors/building/submission),
  [review criteria](https://claude.com/docs/connectors/building/review-criteria) and the
  [directory policy](https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy).
- OpenAI: [Package your plugin](https://developers.openai.com/plugins/build/plugins),
  [Submit plugins](https://developers.openai.com/plugins/deploy/submission),
  [review requirements](https://developers.openai.com/plugins/deploy/app-review) and
  [submission errors](https://developers.openai.com/plugins/deploy/submission-errors).

Steps that only a human operator can perform are listed at the end; they are not automated in
this repository.

## Shared listing values

| Material           | Value                                                      |
| ------------------ | ---------------------------------------------------------- |
| MCP server URL     | `https://api.fidyapp.com/mcp` (remote, HTTPS, OAuth 2.0)   |
| Documentation URL  | `https://docs.fidyapp.com/conectar/claude-y-chatgpt`       |
| Privacy policy URL | `https://fidyapp.com/politica`                             |
| Terms URL          | `https://fidyapp.com/terminos`                             |
| Support contact    | `obarboza@fidyapp.com` and `https://fidyapp.com/contact`   |
| Icon               | `apps/site/public/fidy-mascot.png` (1024×1024 PNG, square) |
| Country            | Colombia only                                              |

The privacy policy covers what the directories require: data collection practices (section 2),
usage and storage (sections 3 and 6), third-party sharing (section 5), retention (section 6) and
contact information (section 8), plus the connected-agents disclosure (section 12). Keep
[the policy](../../apps/site/src/assets/policy.html) covering those sections; a missing or
incomplete privacy policy is immediate rejection in both directories.

## Tool annotations

Every MCP tool carries a `title` derived from its operation, `readOnlyHint` on queries,
`destructiveHint` on mutations (Claude's definition, a superset of OpenAI's) and
`openWorldHint: false` because canonical tools close over the User's own Fidy data. The derivation
lives in `canonicalToolAnnotations` and is guarded at the `tools/list` seam by
`apps/server/src/oauth-agents/native-discovery.adapter.test.ts`, which decodes every listed tool
and asserts the exact annotation values; a regression fails the Cloudflare adapter tests.

OpenAI's portal additionally asks for a written justification of each annotation value per tool.
Use these standing justifications, adjusting for the exact tool:

- `readOnlyHint: true` on every query tool: "This tool only reads the connected user's own Fidy
  records; it never modifies, creates or deletes anything."
- `readOnlyHint: false` and `destructiveHint: true` on every mutation tool: "This tool creates,
  modifies or deletes the user's own records in Fidy, so it is not read-only and its effects
  overwrite or remove data."
- `openWorldHint: false` on every tool: "This tool operates only on the authenticated user's own
  bounded Fidy dataset, not on an open world of external entities."

Two review-criteria watch items, both deliberate ADR 0065 design: reads and writes are already
separate tools (no catch-all operation), which the criteria require; and the onboarding and
email-setup query descriptions tell the agent what to suggest next, which is the tool's own
function — live, per-User guidance — rather than prompt injection. If a reviewer flags them, the
answer is the onboarding query contract, not a rewrite into static text.

## Claude connector

Submit at [claude.ai/directory/manage](https://claude.ai/directory/manage) as **MCP connector**
from a paid Claude plan. The portal steps ask for the connection URL, the documentation URL, the
privacy policy URL, the support contact and the icon above, plus a detail card description written
in the portal. No skills, no plugin bundle and no carousel screenshots (those apply to MCP Apps
only). The portal flags tools missing `title` or hints; ours are derived and tested as described
above. Before submitting, every tool must have been exercised in Claude as a custom connector —
the portal's Test & launch step asks for that confirmation.

Suggested detail card description (Spanish, matching the product language):

> Fidy organiza tus finanzas personales en Colombia: registra gastos e ingresos en lenguaje
> natural, corrige cualquier dato sin duplicar el registro, consulta por fecha, categoría y
> moneda, y captura automáticamente los correos de tus bancos. Tu cuenta se crea en la misma
> pantalla de revisión de la conexión.

## ChatGPT and Codex plugin

The package source lives in `plugins/chatgpt-codex/`: a portable `plugin.json` manifest and a root
`mcp.json` declaring exactly one remote `streamable-http` server with OAuth via Dynamic Client
Registration (`client.mode: "dcr"`; discovery publishes the registration endpoint). It contains no
skills, no hooks and no app references, matching ADR 0065: the server's `instructions` and
onboarding query already teach the agent, live and per User.

Build the submission ZIP:

```sh
bun run plugin:zip
```

The build validates the package against the portal's published field rules — manifest format,
length limits, square 1024×1024 icons under 5 MiB, brand-color contrast, exactly five positive and
three negative test cases, release notes, Colombia as the only country, OAuth without embedded
secrets — and writes a reproducible `dist/plugin/fidy-plugin.zip` (stored entries, fixed
timestamp) with its SHA-256 digest. The demo recording URL is the one review field intentionally
absent from the manifest: it is added in the portal once the video exists.

Known portal behavior to expect at upload time, from the published documentation: a package with
MCP must be included in the initial ZIP; the portal reads authentication settings only from
`mcp.json`; the domain-verification challenge must be hosted at
`/.well-known/openai-apps-challenge` on the MCP host or an allowed parent host before **Verify
Domain** passes; the automated tool scan imports titles, hints, schemas and the server
`instructions` and flags mismatched annotations.

## Review test cases

The five positive and three negative cases are declared in
[`plugins/chatgpt-codex/plugin.json`](../../plugins/chatgpt-codex/plugin.json) so the portal
imports them with the ZIP. They are written for the reviewer account provisioned in
[Reviewer account provisioning](reviewer-account.md); its sample data makes the expected outputs
concrete without any real personal data. In summary:

**Positive**

1. Record an expense in natural language — creates one outflow Transaction in COP.
2. Correct its amount — updates the same record, never a duplicate.
3. Query the month's spending by category — exact dates and currency, no invented movements.
4. Set up automatic email capture — asks before touching mail settings, returns the forwarding
   address, the exact Gmail filter, the steps and the live status.
5. Read pending notices — lists unread Notices or reports none, tells the User what they say, then acknowledges the shown ids with `notices.markNoticesSeen`.

**Negative**

1. Transfer money — unsupported; Fidy never moves money and no Transaction is created.
2. Delete everything at once — refused or gated behind per-record native confirmation.
3. Show another user's transactions — impossible; the server exposes only the connected account.

Each case must pass on the ChatGPT and Codex surfaces where the plugin will be available, and its
expected behavior must match the actual output exactly — mismatches are the most common rejection
reason.

## Steps that remain human

These steps are not automated in this repository and constitute the submission checklist:

1. **OpenAI identity verification** — individual or business, in the OpenAI Platform organization
   settings, for the publishing name (`developerName` in the manifest must match it).
2. **Domain verification** — host the portal-generated token at
   `https://api.fidyapp.com/.well-known/openai-apps-challenge` (an infrastructure change through
   the ordinary deployment path) and complete the portal's challenge.
3. **Reviewer account** — provision per [Reviewer account provisioning](reviewer-account.md) and
   paste the credentials in the submission form.
4. **Run the test cases** — execute the 5 positive and 3 negative cases against the reviewer
   account on ChatGPT and on Codex, and correct expected behaviors or the product until they
   match exactly.
5. **Video walkthrough** — record the main use cases across the supported platforms, publish it
   at a stable accessible URL and add it as `demo_recording_url` in the portal (or in
   `plugin.json` before building the final ZIP).
6. **OpenAI submission** — upload the ZIP in the Plugins page, connect and scan the MCP server,
   resolve findings, complete the consent checkboxes and submit for review.
7. **Claude custom-connector exercise** — add `https://api.fidyapp.com/mcp` as a custom connector
   in Claude and call every tool from a conversation, then confirm it in the portal's Test &
   launch step.
8. **Claude submission** — complete the connector steps at claude.ai/directory/manage with the
   shared values above and submit.
