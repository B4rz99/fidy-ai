# Session

The app's WebSession owner. It starts and redeems an app pairing, keeps the returned bearer in
secure storage, projects the signed-in User into `sessionAtom`, and retires everything on logout.

- Login is refused while a bearer is stored.
- Redemption polls once immediately, then at the server's interval, and honours the retry delay
  on rate limiting.
- Logout revokes the WebSession on the server; a server that already forgot it still retires
  locally. Any other failure leaves the session in place so the User can retry.
- A `401` while loading the User retires the session.
- Retirement deletes the bearer and replaces the Atom registry, so no session-bound state survives.

Headlessly, secure storage is in memory and pairing approval goes through the local fixture seam.
