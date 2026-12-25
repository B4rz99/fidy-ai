# App lock

Unlocking Fidy with Face ID, Touch ID or a fingerprint, the cover that hides the app in the app
switcher, and Ajustes. `AppLockModel` owns `appLockAtom`; the screens only render it and call the
model.

## The gate

- Unlock is off by default. When it is on, `BearerCustody` in `src/session` gives transport no bearer
  until the phone confirms the User in this run of the app, so a locked app asks the server for
  nothing. The gate is a check on this phone. The server never hears about it, and it never counts as
  authority or freshness.
- Fidy locks when it opens and after one minute or more in the background, and asks for the biometric
  check when it comes to the front locked. The time away is the longer of the phone's clock and its
  monotonic clock, and a clock set back locks at once. Neither clock covers one case: the monotonic
  clock stops while the phone sleeps, so someone with the phone's passcode who sets the clock to the
  minute after the User left keeps Fidy open.
- The phone answers for any face or fingerprint enrolled on it at that moment. Someone with the
  passcode can enroll their own and unlock Fidy.
- Logging out is the only use of the stored bearer while the app is locked. It revokes the WebSession,
  so a User who cannot pass the gate can still leave.
- Only biometrics unlock Fidy. The phone's passcode does not, and on Android neither does face unlock
  that the system rates below strong.

## Screens

- **Offer.** A login or signup on a phone with biometrics enrolled ends in "Protege Fidy con Face ID",
  after the recovery code of a signup is saved. "Ahora no" is remembered on the phone and the offer
  does not return; Ajustes can still turn unlock on. Biometrics enrolled later in the same run bring
  only the toggle. A cancelled confirmation leaves the offer as it was, and a failed one says "No
  pudimos confirmar que eres tú".
- **Lock.** "Desbloquea Fidy" asks for the biometric check at once and again with its button. A
  cancelled check shows no notice. iOS shows its own "Cara no reconocida" with a retry, so Fidy's
  notice appears when the phone gives up. After the check passes on opening, the cover stays until the
  User is loaded.
- **Cover.** Only the logo and the tití, whenever Fidy is not in front, with unlock on or off. iOS
  reports the app as inactive both in the app switcher and behind a system sheet. Behind the biometric
  prompt the screen stays visible until iOS reports the next change, and behind a login provider's
  sheet it stays visible until there is a User or a recovery code to show.
- **Ajustes.** The profile button in Inicio opens it. The toggle appears only with biometrics
  enrolled, asks for the check to turn unlock on or off, and keeps its value when that is cancelled or
  fails. "Cerrar sesión" acts at once and turns unlock off, so the next login offers it again
  unless the User once said "Ahora no". It reads "Cerrando sesión…" while the server answers, and
  tapping it again does nothing. If the server cannot be reached, the session stays and the screen
  says "No pudimos cerrar sesión".

Screen readers move to the heading of the offer and the lock when they appear.

The texts say Face ID, Touch ID or, on Android, "huella".

## Android's recent apps

Android takes the picture for recent apps itself and does not wait for the cover. `app.config.ts`
therefore turns that picture off: from Android 13 with `setRecentsScreenshotEnabled(false)`, and on
older versions with `FLAG_SECURE`, which also blocks screenshots of Fidy. The card shows a plain
background instead of the logo and the tití.

## Services

`Biometrics` and `OfferAnswer` are the feature's seams. `biometrics.adapter.ts` uses
`expo-local-authentication`, `offer-answer.adapter.ts` keeps the answer in secure storage, and
`presence.adapter.ts` reports to the model when the app comes to the front or leaves it. Headlessly,
`biometrics.fixture.ts` plays the sensor, and `presence active` stands for opening the app or coming
back to it.

Commands: `unlock`, `offer <accept|decline>`, `protection <on|off>`,
`presence <active|inactive|background>`, and headless only `sensor
<match|mismatch|cancel|wait|unenrolled>`.
