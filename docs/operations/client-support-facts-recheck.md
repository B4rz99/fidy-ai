# Client support facts recheck

[ADR 0065](../adr/0065-mcp-first-onboarding.md) rests on facts about what the supported hosts can
do. These facts decay as the hosts ship; recheck them against the official sources before relying
on the ADR, and always as part of the launch evidence in
[#2539](https://github.com/B4rz99/fidy-ai/issues/2539). If a fact no longer matches, amend
ADR 0065 rather than working around it in product code.

## Facts to recheck

1. **Native confirmation (MCP elicitation) support per host.** ADR 0065 assumes: Claude Code and
   Codex negotiate native confirmation; the Claude app (web, desktop, mobile) does not, so
   confirmed operations are refused there with a pointer to the web app; ChatGPT support decides
   its confirmed-operation row. Check the current MCP elicitation specification and each host's
   documentation and release notes:
   - [MCP specification — elicitation](https://modelcontextprotocol.io/specification/draft/client/elicitation)
   - Claude: [MCP connectors documentation](https://claude.com/docs/connectors) and support articles.
   - OpenAI: [developer documentation](https://developers.openai.com/) for ChatGPT and Codex MCP support.
2. **MCP Events.** ADR 0065 records that MCP Events are Beta and unsupported by every Claude
   surface, so Notices are pulled through the canonical query instead of pushed. Check the
   current MCP specification and host release notes. If Events become generally available and
   supported, the Notice delivery upgrade is a separate decision, not a silent drift.
3. **MCP Apps confirmation.** ADR 0065 names MCP Apps confirmation as a possible later upgrade
   under the same client-asserted trust ADR 0033 accepted. Check whether MCP Apps are now
   supported in the Claude app; if so, the upgrade question is open but not automatic.
4. **Directory install surfaces.** Claude connectors installable from the directory, and ChatGPT
   and Codex plugins containing only an MCP server installable from the plugin directory, per
   [Directory listings](directory-listings.md). Re-verify the submission requirements still match
   that document.

## Procedure

1. Read the current official sources above. Record the exact documents and their retrieval date.
2. Where documentation is ambiguous, exercise the fact directly in the host with the reviewer
   account: attempt a confirmed operation and observe whether a native review appears, and inspect
   the negotiated client capabilities at connection time where the host exposes them.
3. Compare each fact with ADR 0065's text. Record the outcome per fact on the issue — match or
   mismatch, with evidence references.
4. Any mismatch amends ADR 0065 through the ordinary ADR process before launch claims rely on the
   amended fact. A host gaining elicitation support never weakens the confirmation policy: the
   confirmed set of ADR 0065 still requires its exact native review.
