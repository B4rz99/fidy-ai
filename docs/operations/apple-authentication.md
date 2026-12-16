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
`https://api.fidyapp.com/providers/apple/callback`. Store it as the `APPLE_SERVICES_ID` workflow
secret; Alchemy fixes `APPLE_REDIRECT_URI` to that callback. The web flow requests `code id_token`
with `form_post` and verifies the posted identity token with the Services ID as audience, so no
client secret or signing key is needed for login. A missing Services ID or mismatched callback
fails closed and the web Apple button reports the provider as unavailable.

## Pending Apple Developer account

- [ ] Confirm the Apple Team, the App ID capability and the bundle ID audience.
- [ ] Create the Services ID and verify the domain and return URL.
- [ ] Exercise real Apple signup and login on a device and on the web, including Hide My Email.
- [ ] Add Apple token revocation at erasure and Apple account-deletion notifications; both need a
      Sign in with Apple key.

Protocol references:
[Authenticating users with Sign in with Apple](https://developer.apple.com/documentation/signinwithapple/authenticating-users-with-sign-in-with-apple),
[Verifying a user](https://developer.apple.com/documentation/signinwithapple/verifying-a-user),
[Incorporating Sign in with Apple into other platforms](https://developer.apple.com/documentation/signinwithapple/incorporating-sign-in-with-apple-into-other-platforms).
