# Session

The app's WebSession owner. It starts an app pairing, runs the approval step its caller supplies,
redeems the pairing, keeps the returned bearer in secure storage, projects the signed-in User into
`sessionAtom`, and retires everything on logout. `BearerCustody` sits between secure storage and
everything that uses the bearer, and supplies it to transport through `BearerSource`.

- Custody stores the bearer with whether unlock protects it. `usable` returns a protected bearer
  only after the User passed the check and while they have not been away for five minutes; transport and
  the owner read that, and get none when secure storage cannot be read. `storedIgnoringGate` serves
  two callers: logout, which must revoke the WebSession even when the app is locked, and the check
  that refuses a second login. Both fail when secure storage cannot be read. `gate` never fails: it
  answers from memory and the clocks with the last protection read. A new bearer is never protected.
  The [app lock](../features/app-lock/FEATURE.md) tells custody when the User passes the check,
  leaves Fidy and comes back.

- The stored session also holds an `outbox`: opaque entries a feature needs to send later. Custody
  gives it out under the same rule as `usable`, a new bearer starts it empty, and it is deleted with
  the bearer. The owner's `whileCurrent` runs a write only while its session is current, so an entry
  never reaches the next User.
- Login is refused while a bearer is stored.
- Redemption polls once immediately, then at the server's interval, and honours the retry delay
  on rate limiting. A poll that fails in transport, at its deadline or with a 5xx is logged and
  polling continues until the pairing expires, because the app may be in the background while the
  User approves. The last wait is lengthened so that the last poll lands three seconds before expiry,
  as long as answers take up to three seconds. That leaves time for its answer and for a phone clock
  slightly behind the server. No wait is shorter than the delay the server last asked for, so a rate
  limit near expiry can move the last poll earlier or later. An answer that does not decode fails as
  `Unavailable` at once.
- The server gives expired, refused, redeemed and unknown pairings one answer. The caller chooses
  what a refusal means: `final`, used by Apple, Google, Microsoft and `login --as`, ends the login;
  `askAgain`, used by WhatsApp, polls once more after the interval, because the server can expire the
  code before the phone does and refuses while an earlier unanswered poll still holds the pairing. If
  the pairing has expired by the phone's clock it reads as expired, and a second refusal is final. A
  phone clock several seconds behind the server can therefore show an expired code as refused.
- The bearer is disclosed once, so a poll whose answer was lost may have consumed the pairing. A
  refusal that ends the login after it reports `RefusedAfterLostAnswer`, and each login decides what
  to tell the User. The bearer never reached the app, so the app cannot end that WebSession; it lasts
  until it expires or the User closes every session.
- Cancelling a login after its bearer arrived, or failing to store the bearer, revokes the
  WebSession on the server for at most three seconds, then deletes the bearer and projects no User.
  A failed revocation is logged and ignored. Cancelling while a redeeming poll is in flight is a
  lost answer.
- Logout revokes the WebSession on the server; a server that already forgot it still retires
  locally. Any other failure leaves the session in place so the User can retry.
- Reading state while signed in reloads the User, so a `401` from server-side expiry, revocation,
  erasure or Consent withdrawal retires the session. If the User does not load for any other
  reason, such as no connection, state keeps the last projection.
- When Fidy opens with a stored session and the User does not load, state projects `UserUnavailable`:
  the app opens Inicio instead of the login, and Inicio can load the User later. A login whose
  User does not load stays at the login with its notice. A signup that
  created a User still shows its recovery code, and then the login without a notice.
- Retirement deletes the bearer and then replaces the Atom registry, so no session-bound state
  survives and nobody sees the new registry with the old bearer. A logout answered late retires only
  the session it started from, and a `401` that arrives while the User logs out does not say that
  the session ended.
- `startedByLoginAtom` says that this run's session came from a login or signup, not from storage. The
  app lock offers unlock only then.

Headlessly, secure storage is in memory. The command catalog's `LoginApproval` approves pairings
through `login-approval.fixture.ts`; the owner never sees fixture names. On a device,
`secure-storage.adapter.ts` beside the seam uses `expo-secure-store` to keep the session in the
Keychain or Keystore, readable only while the device is unlocked.
