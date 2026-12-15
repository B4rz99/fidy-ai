# Provider linking

A signed-in User without a ProviderCredential, such as one created from WhatsApp, sees a prompt to
link Google or Microsoft. The application session context reports the standing, so the first web
access after WhatsApp approval of the BrowserLoginPairing shows the prompt. "Ahora no" hides it for
the mounted page and moves focus to the page heading; the User can keep using Fidy without linking.

Linking runs on the [provider sign-in module](../provider-sign-in/FEATURE.md) with the link purpose:
a fresh BrowserLoginPairing is the browser-bound proof for a provider attempt with the `link`
intent, and the module completes through the session-bound link endpoint. The server refuses a
provider account that belongs to another User. Issues present through the module's shared severity
table with the prompt's own copy: a blocked popup is a warning, a failure is an error. The prompt
keeps its own dismissal, focus and waiting copy, and its provider buttons stay focusable while a
sign-in is pending.

A stale session error carries the "Iniciar sesión de nuevo" action back to the login page.

A successful link discloses the BackupRecoveryCode once through the module's recovery-code piece,
with a copy action as in Cuenta; the page wipes it after the User confirms saving it. A provider
account already linked to this User explains itself once and the prompt retires. A lost response
cannot re-disclose the code; the User can create a new one in Cuenta.
