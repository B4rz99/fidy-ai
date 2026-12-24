# Session

The app's WebSession owner. It starts an app pairing, runs the approval step its caller supplies,
redeems the pairing, keeps the returned bearer in secure storage, projects the signed-in User into
`sessionAtom`, and retires everything on logout. Secure storage supplies the bearer to transport
through `BearerSource`.

- Login is refused while a bearer is stored.
- Redemption polls once immediately, then at the server's interval, and honours the retry delay
  on rate limiting. A poll that fails in transport, at its deadline or with a 5xx is logged and
  polling continues until the pairing expires. The bearer is disclosed once, so a refusal after such
  a failure reports `Unavailable` rather than `PairingRefused`.
- Logout revokes the WebSession on the server; a server that already forgot it still retires
  locally. Any other failure leaves the session in place so the User can retry.
- Reading state while signed in reloads the User, so a `401` from server-side expiry, revocation,
  erasure or Consent withdrawal retires the session. If the server is unreachable, state keeps
  the last projection.
- Retirement deletes the bearer and replaces the Atom registry, so no session-bound state survives.

Headlessly, secure storage is in memory. The command catalog's `LoginApproval` approves pairings
through `login-approval.fixture.ts`; the owner never sees fixture names. On a device,
`secure-storage.adapter.ts` beside the seam uses `expo-secure-store` to keep the bearer in the
Keychain or Keystore, readable only while the device is unlocked.
