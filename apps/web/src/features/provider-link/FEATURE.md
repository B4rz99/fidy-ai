# Provider linking

A signed-in User without a ProviderCredential, such as one created from WhatsApp, sees a prompt to
link Google or Microsoft. The application session context reports the standing, so the first web
access after WhatsApp approval of the BrowserLoginPairing shows the prompt. "Ahora no" hides it for
the mounted page and moves focus to the page heading; the User can keep using Fidy without linking.

Linking uses a fresh BrowserLoginPairing as the browser-bound proof for a provider attempt with the
`link` intent, then completes through the session-bound link endpoint. The server refuses a provider
account that belongs to another User. A successful link discloses the BackupRecoveryCode once, with a
copy action as in Cuenta; the page wipes it after the User confirms saving it. A lost response cannot
re-disclose the code; the User can create a new one in Cuenta.
