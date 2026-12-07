# Host matrix launch checks

The launch evidence matrix of [#2539](https://github.com/B4rz99/fidy-ai/issues/2539): every
supported host proves connection with signup inside the review, recording and Correction,
confirmed-operation behaviour and Notices before launch. The pinned-host production runner covers
Claude Code and Codex; the Claude app and ChatGPT are checked by hand with this procedure.

| Journey                     | Claude app    | ChatGPT     | Claude Code | Codex  |
| --------------------------- | ------------- | ----------- | ----------- | ------ |
| Connect + sign up in review | manual        | manual      | runner      | runner |
| Record + correct            | manual        | manual      | runner      | runner |
| Confirmed operation         | refused → web | per support | native      | native |
| Notices                     | manual        | manual      | runner      | runner |
| Agent-led email setup       | manual        | manual      | manual      | manual |

## Evidence rules

Follow the evidence rules of [Production launch](production-launch.md): record UTC time, exact Git
revision, host application versions, procedure, expected and observed outcome on the issue, with
metadata-only references. Never paste credentials, authorization or callback URLs, provider
sign-in content, financial data or Notice content into the issue or the evidence files. Use the
reviewer identity and its synthetic sample data from
[Reviewer account provisioning](reviewer-account.md); never a real person's account. A `PENDING`
row means unproved, not healthy. Do not weaken issuer, resource or confirmation policy because a
host fails a row.

## Runner rows: Claude Code and Codex

Prerequisites: macOS with the pinned Claude Code and Codex binaries, the deployed production
release of the revision under test, and an operator-approved synthetic run namespace. The runner
uses real pinned clients against `https://api.fidyapp.com/mcp` with a canned loopback model, so it
needs no paid inference; every model decision is fixed and proves nothing about model behaviour.

```sh
bun scripts/mcp/production-journey.ts \
  --claude /absolute/path/to/claude \
  --codex /absolute/path/to/codex \
  --output /private/evidence/directory \
  --namespace unique-synthetic-run
```

The runner sequences, per host:

1. **Connect + sign up in review.** `mcp login` with no scope flags, proving the default install
   command needs none. The runner writes the authorization URL to `<host>-authorize-url.txt` in a
   private directory and waits. Open that URL in the browser, sign up inside the review with the
   reviewer identity (accept the processing Consent, choose the provider) and approve the
   preselected `read write` permissions. The host's loopback callback completes the login; where
   the host cannot receive it, paste the callback URL into `<host>-callback-url.txt`. Signup in
   the review is the operator-observed part of this row: record that the review created the
   account and connected the agent in one screen, with no separate login detour and no
   BackupRecoveryCode step.
2. **Record + correct, then Notices.** The journey mode reads Categories, creates a Budget,
   records two Transactions in one atomic batch, corrects one Transaction and reads Notices. It
   passes only when every canonical result matches its published schema and **no native
   confirmation form appears**: recording and correcting are unconfirmed operations under
   ADR 0065, so a form here fails the run. The Notices read returning a valid result (empty or
   not) is the runner's Notices row.
3. **Confirmed-operation behaviour.** The cancel mode answers the native form negatively and the
   headless mode cannot answer at all; both pass only with a `user_action_required` refusal and no
   committed deletion. The accept mode answers affirmatively and passes only when the deletion
   commits. This order is deliberate: cancel and headless leave the Budget in place, accept
   removes it.
4. **Catalog.** The retained native catalog must match the exact `read write` permission contract
   in `scripts/mcp/production-catalog.ts`, and no account-security operation identifier may leak
   into any tool schema.

A pass writes metadata-only summaries (`*-safe.json`) and `evidence-safe.json` per host. Files
named `*-private.json` stay in the operator's private output directory and are never uploaded.
Logout runs last; revoke the test connections afterwards in
[Configuración → Accesos](https://app.fidyapp.com/settings/access) and record the revocation.
Agent-led email setup is not automated in any host: run it by hand as below, including in Claude
Code and Codex.

## Manual rows: Claude app and ChatGPT

Run every row in the Claude app (web or desktop) and in ChatGPT with the reviewer identity. Record
the exact application version or web build date.

1. **Connect + sign up in review.** Add Fidy as a custom connector with
   `https://api.fidyapp.com/mcp` (the directory listing is not yet live). Expected: the browser
   opens the Fidy review on one screen — the client's claimed name, the preselected Consultar and
   Crear y modificar permissions, the duration, the Consent disclosure and the provider buttons,
   disabled until Consent is ticked. Sign up with the reviewer identity. Expected: the account is
   created and the agent connected in one pass, with no login-page detour and no
   BackupRecoveryCode step. Back in the host, the agent can read Fidy immediately.
2. **Record + correct.** Ask the agent to record an expense in natural language, then to correct
   its amount or notes. Expected: both succeed inside the conversation, the correction updates the
   same Transaction rather than duplicating it, and neither step asks for any confirmation —
   these hosts have no native confirmation and ordinary record/correct work must not need one.
3. **Confirmed operation.** Ask the agent to delete the Transaction.
   - Claude app: expected refusal — the host negotiates no native confirmation, so the agent
     reports it cannot do that here and points the User to the web app to finish it.
   - ChatGPT: behaviour follows the current client support facts (see
     [Client support facts recheck](client-support-facts-recheck.md)). If the host negotiates
     native confirmation, the native review appears and both its refusal and its acceptance are
     exercised; otherwise the same refusal with the web destination is expected.
4. **Notices.** Arrange for a Notice to exist (for example the welcome Notice staged at signup),
   then ask the agent what is new. Expected: the agent reads the Notice through the canonical
   query and relays it as data; a second agent or a second read does not present it as new again.
5. **Agent-led email setup.** After the first Transaction, ask the agent to set up automatic
   email capture. Expected: the agent asks permission before touching any mail setting, reads the
   setup query for the Forwarding address, the exact Gmail filter, the steps and the live status,
   and then either operates Gmail itself (when the host has Gmail access) or walks the User
   through the same steps with the filter ready to copy. Finish with a Manual forward of the
   latest bank email; the agent must report capture tested and working, showing the recorded
   Transaction.

Any row that cannot be exercised because the host or its Gmail access is missing is recorded as
such on the issue — never as a pass.
