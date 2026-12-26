# Authentication

Login and signup with Apple (iOS only), Google or Microsoft, and login by approving a code in
WhatsApp. `AuthenticationModel` owns `authenticationAtom` (Choosing, Waiting, StartingWhatsApp,
WaitingForWhatsApp or RecoveryCode) and `recoveryCodeAtom`; the screen only renders them and calls
the model. `signedInAtom` decides whether the tabs or the login route show. `providerSheetOpenAtom`
is true while a provider's sheet is open; the [app lock](../app-lock/FEATURE.md) reads it to leave
the login visible behind the sheet.

- Choosing `login` or `signup` shows the same screen titled "Inicia sesión" or "Crea tu cuenta".
  Signup loads the server's signup Consent disclosure and keeps every provider disabled until the
  User accepts it; a disclosure that fails to load shows a retry. Both platforms show "Continúa con"
  over one row of equal logo-only buttons, each labelled "Continuar con …" for screen readers: Apple
  (iOS only), Google, Microsoft and, on login only, WhatsApp.
- Continuing starts a BrowserLoginPairing at `/app/pairings`; its private verifier never leaves the
  app. `POST /app/providers/{provider}/start` binds the pairing, the intent and, for signup, the
  accepted Consent revision to a provider attempt and returns a one-use ticket. The system
  authentication sheet (`expo-web-browser`, ephemeral) opens `/authorize?ticket=`, which sets the
  PKCE cookie inside the sheet and redirects to the provider. The provider callback verifies the
  identity, never mints a session and redirects to `fidy://auth/return?proof=`, which closes the
  sheet. The one-use return proof only reaches the device that signed in, so a ticket relayed to
  another person's browser cannot be completed by whoever holds the verifier.
- When the sheet closes, the app reads `/status`, then `/complete` with the pairing proof and the
  return proof, then redeems the pairing for the bearer WebSession exactly as headless login does.
  When the server limits `/status` or `/complete`, the app waits the seconds it asked for and repeats
  the request while the pairing lives. A `/status` read that gets no answer is logged and repeated at
  the pairing's interval; a completion that gets no answer is never repeated. Signup records the
  Consent server-side and returns the BackupRecoveryCode once; the app shows it with "Copiar código"
  and "Lo guardé" and keeps it only in memory until acknowledged. Copying goes through the
  `RecoveryClipboard` service; the screen confirms "Código copiado" or says the copy failed.
- Apple uses the native Apple sheet (`expo-apple-authentication`), not the browser sheet.
  `POST /app/providers/apple/start` binds the pairing, intent and Consent revision to an attempt and
  returns a one-use nonce; the sheet signs it into Apple's identity token. `POST
  /app/providers/apple/complete` sends the token with the pairing proof; the server verifies the
  signature against Apple's keys, the issuer, the bundle ID audience, the nonce and the expiry,
  binds the ProviderCredential by Apple issuer and subject, and the app redeems the pairing as for
  Google. An Apple private relay address is stored as an ordinary contact email.
- WhatsApp starts a pairing and opens `wa.me` with the server's published message, "Aprueba el
  código de inicio de sesión XXXX-XXXX", ready to send, through the `WhatsApp` service. The waiting
  screen says "Preparando el código…" until the pairing starts, then shows the two-digit number to
  tap in WhatsApp, the public code and the time left, derived from the pairing's `expiresAt` on every
  tick so it is right after the app was in the background. "Volver a WhatsApp" reopens the same
  message; "Cancelar" returns to login without a notice and stops the polling, so a later approval
  signs nobody in. A code that expires returns to login with "El código venció", or as refused when
  the phone's clock is several seconds behind the server. A login whose session answer was lost
  returns as refused. Sending the message does not approve: Fidy answers with three numbers and only
  the one on this screen signs the User in. Another number ends the pairing, and the app returns to
  login as refused. A sender without a Fidy User leaves the code pending until it expires.
- Screen readers announce every notice and the number to tap when they appear, never the countdown.
  Android reads them from a live region; iOS has none, so the screen posts an announcement.
- One attempt runs at a time. Repeated taps start one pairing, and an attempt only changes the state
  it put on screen, so a replaced attempt cannot overwrite its successor. An attempt can still be
  fetching its session after its recovery code is acknowledged; continuing again first ends it and
  waits for its cleanup, up to three seconds when the server does not confirm the revocation, so it
  cannot delete its successor's bearer.
- Dismissing the sheet or cancelling a provider shows "Cancelaste el acceso"; an unknown account or
  a refusal shows "No pudimos iniciar sesión" ("No pudimos crear tu cuenta" during signup), which
  after WhatsApp asks the User to continue with WhatsApp again; a provider login refused after its
  session answer was lost asks the User to check the connection instead, because the approval may
  have created a User; a completion whose outcome the app cannot learn shows "No pudimos confirmar el
  acceso" and asks the User to log in to check, because the account may exist and its recovery code
  is not shown again.
- A WebSession the server ended, including through "Cerrar sesión en todos los dispositivos" on the
  web, returns the User to login with "Tu sesión terminó". So does an unlock that finds no stored
  session on the phone.
- "Recupera tu cuenta" opens web recovery at `app.fidyapp.com/login` through the
  `ExternalPage` service, as the privacy policy link does.
- The feature's native adapters sit beside its contract: `provider-sheet.adapter.ts` implements the
  system authentication sheet, `apple-sign-in.adapter.ts` the native Apple sheet,
  and `external.adapter.ts` opens WhatsApp and web pages with React Native's `Linking` and copies
  recovery codes; `src/native/runtime.ts` supplies them to the native
  runtime.
- The fixture provider sheet used by `continue --as` is `provider-sheet.fixture.ts` in
  `src/commands/` and reaches only the headless runtime and the development bridge; store bundles
  carry the native `provider-sheet.adapter.ts` alone. `apple-sign-in.fixture.ts` plays Apple: the
  local server signs fixture identity tokens with fake keys for the nonce. `fidy-app --remote
  continue apple` opens its page in the system sheet, because simulators cannot complete a real Apple
  sign-in; tapping the button uses the native sheet, and store builds carry only `apple-sign-in.adapter.ts`.
- `whatsapp.fixture.ts` plays the User in WhatsApp for `continue whatsapp --as`: it reads the code
  from the message, and `LoginApproval` sends it and taps the matching number, without leaving the app. `dismiss` sends
  nothing and leaves the app waiting. If the `fidy-app --remote` client leaves during the approval,
  the app keeps waiting with its code until it is approved, cancelled or expires.

The return uses the `fidy` scheme until the Apple Team ID and Android release signing certificate
are known for a verified Universal Link and App Link. The return proof is useless without the
pairing's private verifier, which never leaves the app.

Commands: `intent <login|signup>`, `consent <accept|decline>`, `continue <apple|google|microsoft> --as
<alice|bob|new|deny|dismiss>` (the fixture provider's choice), `continue whatsapp --as
<alice|bob|dismiss>`, `cancel` (leave a waiting login), `reopen-whatsapp` ("Volver a WhatsApp"),
`retry-disclosure`, `privacy-policy`, `recover` ("Recupera tu cuenta"), `copy-recovery-code` and `saved`
(acknowledge the recovery code). Headless, `openedPage` in the reply is the last WhatsApp message,
privacy policy or recovery address the app opened; provider sheets are not recorded. With `--remote`
it is `null` and the phone opens the address, except for `continue whatsapp`, which the fixture plays.
