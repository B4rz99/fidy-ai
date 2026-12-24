# Session

The app's WebSession owner. It starts an app pairing, runs the approval step its caller supplies,
redeems the pairing, keeps the returned bearer in secure storage, projects the signed-in User into
`sessionAtom`, and retires everything on logout. Secure storage supplies the bearer to transport
through `BearerSource`.

- Login is refused while a bearer is stored.
- Redemption polls once immediately, then at the server's interval, and honours the retry delay when
  the server says this pairing is polled too fast. The caller chooses what happens when a poll
  brings no session: `failFast`, used by Apple, Google, Microsoft and `login --as`, ends the login
  at the first refused or unanswered poll.
- `tolerant`, used by WhatsApp, keeps polling at the server's interval until the pairing expires
  after a transport failure, a timeout, a server error or the `429` the server gives a network that
  sends too many requests, because the app may be in the background while the User approves. These
  polls count as unanswered. It asks once more a second before expiry, so an approval given at the
  last moment still signs the User in. Any other answer, such as one that does not decode or is over
  the size bound, fails as `Unavailable` at once.
- The server gives expired, refused, redeemed and unknown pairings one answer. A `tolerant` first
  refusal is asked again after one interval: if the pairing has expired by the phone's clock it reads
  as expired, and a second refusal is final. A phone clock several seconds behind the server can
  therefore show an expired code as refused.
- The server consumes a pairing when it answers. If that answer is lost, later polls are refused, so
  a final refusal after an unanswered poll fails as `Unavailable`, unless the server has since said
  the pairing is still pending. The bearer never reached the app, so the app cannot end that
  WebSession; it lasts until it expires or the User closes every session.
- Cancelling a login after its bearer arrived, or failing to store the bearer, revokes the
  WebSession on the server for at most three seconds, then deletes the bearer and projects no User.
  A failed revocation is logged and ignored. Cancelling while a redeeming poll is in flight is a
  lost answer.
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
