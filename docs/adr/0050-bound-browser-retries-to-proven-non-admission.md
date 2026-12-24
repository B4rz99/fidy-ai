# Bound browser retries to safe requests and proven non-admission

All derived browser clients use a validated exact origin, credentials, no-store requests, manual
redirects, and boundary-specific deadlines and response limits. Authentication and enrollment have
their own published codecs. An injected transport can replace Fetch without replacing these checks.
Diagnostics project safe metadata, including the separately validated trace receipt that the
upstream HTTP client's response serialization omits.

Retry GET and HEAD transport failures once. Canonical requests and safe web-auth reads can retry
a declared unadmitted resource refusal only after the complete refusal codec proves what happened.
Use a bounded Retry-After within the original deadline, including decoder load and queue time.
Canonical requests share two active transfers for each client, and retry pacing does not occupy a
transfer slot. Hosted Turn requests take no slot, because the server can hold a progress read until
the Turn settles. Avoid replaying uncertain mutations or enrollment/authentication submissions.

BrowserLoginPairing redemption is the exception: its poll is also its single-use redemption, and the
server answers a repeated proof as pending or with the closed invalid refusal, never with a second
WebSession ([ADR 0015](0015-browser-paired-web-authentication.md)). After a transport failure,
deadline or 5xx the browser first reads the public session identity, because a committed redemption
may have set the cookie, then polls on at the server's cadence until the pairing expires. A refusal
after a lost answer, without a new WebSession, is reported as uncertain rather than invalid.
Redemption after provider authentication follows the same rule.

Sign-in admission refuses before any sign-in work, in the 429 body each route publishes, and states
the seconds until its window reopens. That refusal proves non-admission, so pairing polls, provider
status reads and provider completions wait that long and repeat the request while the pairing lives.
A provider status read that gets no answer is repeated too. A completion that gets no answer is not.

Present refresh and refresh failure separately from the retained successful result. Declared
failures keep their typed meaning while defects and interruption use closed discriminators rather
than exposing Causes. A canonical 401 signals the bound browser lifetime once. The ordinary
binding read requests public session identity without adopting or renewing another cookie.

The native HTTP response adapter transfers ownership of an unlocked body and the resolved request
signal. The consumer must read, cancel or abort that lifetime using the returned Response.
Explicit null detaches an inherited signal. Cleanup errors never replace the primary result
or reopen a terminal resource.

For streamed requests, install cleanup before a synchronous Effect callback can resume.
Cancellation must leave the reader lock releasable even when the runtime throws during cancel.
Limit and deadline failures disclose no request bytes. A caller interruption stays interruption,
including at a boundary that maps malformed JSON and normal read failures to absence.
