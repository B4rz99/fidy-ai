# Provider Sign-In

One module owns browser sign-in through Google or Microsoft: the headless owner in
`sign-in.ts`, the `useProviderSignIn` hook and the composable presentation pieces (region,
provider choices, Consent check, feedback, recovery code) composed by the authentication,
linking and OAuth review screens.

Purposes are closed: account (login or signup), link and approval. The module performs each
purpose's final step itself — complete, link or `POST /web/oauth/connect` — so there are no
caller finish callbacks. Gates are open or Consent; the Consent gate owns the checkbox, so
the revision sent to the server is the one the screen showed.

The popup opens synchronously in the click handler and closes on every exit: unmount,
`pagehide`, authentication end and superseded attempts. The hook returns the mounted ref
callback that attaches this lifetime to the composed screen. One `issueSeverity` table
classifies every issue; a blocked popup is always a warning. Cancellation before the final
request is "cancelled"; afterwards the outcome is "uncertain". Only the invoked button shows
the waiting label, and sensitive proof stays with the mounted owner. Issues that need one —
a stale session — carry a caller action inside the feedback piece.
