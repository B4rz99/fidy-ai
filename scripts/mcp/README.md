# MCP verification

Run the local runner regressions and the complete OAuth/MCP integration suite:

```sh
bun run test:ci-tools
bun run --cwd apps/server test:cloudflare cloudflare/oauth-agents
```

Run the pinned-host production journey for the launch matrix of #2539:

```sh
bun scripts/mcp/production-journey.ts \
  --claude /absolute/path/to/claude \
  --codex /absolute/path/to/codex \
  --output /private/evidence/directory \
  --namespace unique-synthetic-run
```

It drives real Claude Code and Codex clients against `https://api.fidyapp.com/mcp` with a canned
loopback model: connect with no scope flags and signup completed by the operator inside the OAuth
review, an unconfirmed record-and-correct journey that reads Notices, native cancel, headless
refusal and accept of a confirmed deletion, and the exact `read write` catalog contract. The full
procedure and evidence rules live in
[Host matrix launch checks](../../docs/operations/host-matrix-checks.md). Run it only against the
operator-approved synthetic namespace; never upload the `*-private.json` files.

The local confirmation bridge uses `native-confirmation-hosts.ts`; it never runs Production OAuth.
See the opt-in instructions in the owning confirmation test.

The bridge forwards native acceptance without any per-operation browser decision. Acceptance,
cancellation, and headless cases traverse the same public ingress/Core/User SQLite path. The owner
accepted client-asserted approval in #1564: this harness does not establish physical human presence.
Loopback forwarding rewrites Host along with the fixture URL so public ingress retains Host/Origin
checks. The retained evidence was refreshed for #1564 with Claude Code 2.1.289 and Codex 0.160.0.
