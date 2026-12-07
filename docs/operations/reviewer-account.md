# Reviewer account provisioning

Directory reviewers (OpenAI, and any future directory that asks for demo credentials) sign in to
one reviewer User that holds only synthetic sample data. The decision and its security rationale
are recorded in [ADR 0065](../adr/0065-mcp-first-onboarding.md): the reviewer signs in with a
dedicated Google Workspace identity through the ordinary OAuth review — there is no reviewer-only
sign-in code path in the product.

## Properties of the reviewer identity

- One dedicated Google Workspace user in the `fidyapp.com` workspace, created by the workspace
  administrator. It is never a personal account and never receives financial mail.
- Two-step verification stays off for this identity, because directory reviewers must sign in
  without MFA, SMS, email codes or magic links. The workspace administrator resolves any Google
  device challenge from the Workspace admin console, not in the product.
- The password is generated once, stored in the operator's credential custody, and shared only
  inside the directory's submission form. Rotating it invalidates a live submission, so rotate it
  only between submissions and update the reviewer User's seeding expectations accordingly.
- The mailbox is a real Workspace mailbox so that email forwarding exercises are possible, but no
  bank ever writes to it.

## Provisioning procedure

1. The workspace administrator creates the identity and hands the credentials to the operator
   through the operator's credential custody. Never commit the address's password anywhere.
2. In any remote-MCP host (for example Claude Code with
   `claude mcp add --transport http fidy https://api.fidyapp.com/mcp`), start a Fidy connection.
   In the OAuth review at `app.fidyapp.com`, accept the processing Consent and choose
   **Continuar con Google**, signing in with the reviewer identity. This creates the reviewer
   User, its ConsentRecord and TrialPeriod through the ordinary signup path. Disconnect that test
   connection afterwards in
   [Configuración → Accesos](https://app.fidyapp.com/settings/access); it is not the reviewer's.
3. Grant the reviewer User manual Pro so a TrialPeriod expiry cannot interrupt a review window:

   ```sh
   bun run pro grant <reviewer-mailbox>
   ```

   Use the mailbox exactly as verified in Settings → Account. See
   [Manual Pro grants](manual-pro-grants.md).

4. Log the repository CLI in as the reviewer User and seed the sample week:

   ```sh
   bun run cli login --recipient 'Siembra del revisor' --scopes read,write
   python3 scripts/reviewer-sample/seed.py
   bun run cli logout
   ```

   Approve the CLI login in the browser while signed in as the reviewer User. The seeding script
   records twelve synthetic Transactions of the last three weeks — payroll, groceries, utilities,
   lunches, transport, one streaming subscription, one cinema — all in COP with invented
   counterparties explicitly named as examples. It uses only the canonical
   `transactions.createTransaction` operation through the CLI and is additive: each run records
   another copy of the sample week, so reseed only when the review window requires fresh dates.

5. After seeding, revoke the seeding PAT in
   [Configuración → Tokens personales](https://app.fidyapp.com/settings/access). `fidy logout`
   removes only the local access.

## What the reviewer can exercise

With these credentials a reviewer can run every test case in
[Directory listings](directory-listings.md): recording in natural language, Correction of the same
Transaction without duplication, queries by period and category, the onboarding step and the
email-capture setup query (the forwarding address, the exact Gmail filter, the ordered steps and
the live status, none of which require real bank mail), and reading Notices. No real personal
data exists in the account; every Counterparty is an invented example name.

## Operational boundaries

- The reviewer identity never signs in to the operator's own User, and the operator's identity
  never signs in as the reviewer User outside provisioning.
- If OpenAI or Anthropic reports the credentials no longer work, check the Workspace identity
  first (password rotation, accidental 2-Step Verification enforcement, device challenge) before
  touching the product. A sign-in failure of a dedicated account is not a product defect by
  itself.
- When the review ends, the operator may revoke the manual Pro grant and let the reviewer User
  expire; the synthetic data is worthless and its retention follows the ordinary rules.
