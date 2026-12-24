# Configure Sign in with Apple

Sign in with Apple is offered on iOS and the web, never on Android. Identity is the Apple issuer
`https://appleid.apple.com` plus the token subject; email, including a private relay address, is
only contact data.

## iOS app

The app requests the email scope from the native Apple sheet with a server nonce. The server
verifies the identity token's RS256 signature against `https://appleid.apple.com/auth/keys`, the
issuer, the audience `com.obarbozaa.Fidy` (the iOS bundle ID), the nonce, the expiry and the issue
time. Enable the Sign in with Apple capability for that App ID under the Apple Team; the Expo config
sets `usesAppleSignIn`.

## Web

Create a Services ID with Sign in with Apple, domain `api.fidyapp.com` and return URL
`https://api.fidyapp.com/providers/apple/callback`, and a Sign in with Apple private key. Supply
these Production workflow secrets:

| Secret              | Value                                      |
| ------------------- | ------------------------------------------ |
| `APPLE_SERVICES_ID` | Services ID, the web client ID             |
| `APPLE_TEAM_ID`     | Apple Developer Team ID                    |
| `APPLE_KEY_ID`      | Key ID of the private key                  |
| `APPLE_PRIVATE_KEY` | Full contents of the downloaded `.p8` file |

Alchemy passes the key as a redacted Core secret binding and fixes `APPLE_REDIRECT_URI` to that
callback. Any missing value or mismatched callback fails closed: starting Apple login on the
web is refused, and the iOS app keeps working. The Services ID must belong to the same Apple Team as
the app, because Apple subjects are per Team and web login must match an iPhone signup.

The web flow is a server code flow with S256 PKCE. Apple returns the code with `form_post` because
Fidy requests the email scope. That cross-site POST carries no `SameSite=Lax` cookie, so the callback
answers it with a 303 to its own GET, which carries only `state`, `code` and `error`. The GET
exchanges the code with the cookie's verifier and a five-minute client secret signed with the key,
then verifies the returned identity token with the Services ID as audience.

## Pending Apple Developer account

- [ ] Confirm the Apple Team, the App ID capability and the bundle ID audience.
- [ ] Before supplying the secrets or releasing the app, name Apple in the privacy policy and the cookie
      page (`__Host-fidy_apple`), with a new policy revision and digest.
- [ ] Create the Services ID and private key, and verify the domain and return URL.
- [ ] Confirm that Apple refuses a code exchange with the wrong PKCE verifier.
- [ ] Exercise real Apple signup and login on a device and on the web, including Hide My Email.
- [ ] Add Apple token revocation at erasure and Apple account-deletion notifications.

Protocol references:
[Authenticating users with Sign in with Apple](https://developer.apple.com/documentation/signinwithapple/authenticating-users-with-sign-in-with-apple),
[Verifying a user](https://developer.apple.com/documentation/signinwithapple/verifying-a-user),
[Incorporating Sign in with Apple into other platforms](https://developer.apple.com/documentation/signinwithapple/incorporating-sign-in-with-apple-into-other-platforms).
