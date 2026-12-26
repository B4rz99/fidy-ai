# App lock

Unlocking Fidy with Face ID, Touch ID or a fingerprint, the cover that hides the app in the app
switcher, and Ajustes. `AppLockModel` owns `appLockAtom`; the screens only render it and call the
model.

The root layout shows exactly one `screen`: the lock, the opening screen, the offer, or the app.
While Fidy is locked the navigator is not mounted, so no screen with financial content exists behind
the lock. The only thing drawn over a screen is the cover.

## The gate

- Unlock is off by default. State and commands call the setting protection. When it is on,
  `BearerCustody` in `src/session` gives transport no bearer until the phone confirms the User in
  this run of the app, so a locked app asks the server for nothing. The server never hears about the
  gate, and it never counts as authority or freshness.
- Custody works out whether Fidy is locked each time somebody asks: it is protected, and the User
  has not passed the check or has been away for five minutes or more. Custody never stores "locked",
  so a late answer cannot unlock Fidy; the screen shows the last answer the model published.
- Fidy counts as away whenever it is not in front, which includes the app switcher, Control Center,
  a call and a system sheet. A passed check starts the five minutes again. The time away is the
  longer of the phone's clock and its monotonic clock, and a clock set back locks at once. Neither
  clock covers one case: the monotonic clock stops while the phone sleeps, so someone with the
  phone's passcode who sets the clock to just after the User left keeps Fidy open.
- Fidy asks for the biometric check by itself once when it opens and once each time the User returns
  after five minutes, as soon as it is in front. Otherwise only the button asks.
- The phone answers for any face or fingerprint enrolled on it at that moment. Someone with the
  passcode can enroll their own and unlock Fidy. The passcode itself does not unlock Fidy, and on
  Android neither does face unlock that the system rates below strong.
- When secure storage cannot be read, nothing uses the bearer, the last known setting still locks,
  and logging out fails instead of claiming that the session ended. A check that passes while
  storage cannot be read leaves Fidy locked with "No pudimos confirmar que eres tú". If the phone
  lost the stored session, the next unlock ends it in the app and shows the login.
- Logging out is the only use of the stored bearer while the app is locked. It revokes the
  WebSession, so a User who cannot pass the gate can still leave.

## Screens

- **Offer.** A login or signup on a phone with biometrics enrolled ends in "Protege Fidy con Face
  ID", after the recovery code of a signup is saved. "Ahora no" is remembered on the phone and the
  offer does not return; Ajustes can still turn unlock on. Biometrics enrolled later in the same run
  bring only the toggle. A cancelled confirmation leaves the offer as it was, and a failed one says
  "No pudimos confirmar que eres tú".
- **Lock.** Inicio, blurred, behind the phone's prompt, which opens by itself. It is a picture made
  from example data, so nothing of the User's is behind the blur. When the check is cancelled or
  fails, a sheet at the bottom shows the unlock button and "Cerrar sesión". A cancelled check shows
  no notice. iOS shows its own "Cara no reconocida" with a retry, so Fidy's notice appears when the
  phone gives up. After the check passes, on the lock or the offer, the picture stays until the
  prompt is gone and Inicio has its data or shows that it could not load it. After five minutes away
  the app opens at the top of Inicio, with the data it had already loaded.
- **Cover.** Only the logo and the tití, whenever Fidy is not in front, with unlock on or off. iOS
  also reports the app as inactive behind a system sheet: the screen that opened the biometric
  prompt stays visible behind it, and so does the login behind a provider's sheet until there is a
  User or a recovery code to show. If the User leaves Fidy while the prompt closes, Inicio may mount
  under the cover. The privacy policy and account recovery open in the phone's browser. A provider's
  login sheet opens over Fidy, so on iOS the app switcher can show that sheet.
- **Ajustes.** The profile button in Inicio opens it. The toggle appears only with biometrics
  enrolled and changes only from the switch itself. It asks for the check to turn unlock on or off,
  and keeps its value when that is cancelled or fails. "Cerrar sesión" acts at once and turns unlock
  off, so the next login offers it again unless the User once said "Ahora no". It reads "Cerrando
  sesión…" while the server answers, and tapping it again does nothing. If the server cannot be
  reached, the session stays and "No pudimos cerrar sesión" shows until the next logout, a tap on
  the unlock button, a change of the setting, or the User leaves Fidy with the notice in view. The
  other notices clear in the same way.

A prompt is dropped, and a later answer to it ignored, when Fidy goes to the background, when the
User says "Ahora no" and when they leave Ajustes. Android can drop its prompt in the background
without an answer, so the button must be able to ask again.

The system prompt says "Desbloquea Fidy" on the lock and "Confirma que eres tú" when the User
changes the setting; Face ID shows neither. The texts say Face ID, Touch ID or, on Android,
"huella".

A link such as `fidy://ajustes` only opens Fidy where it was: `+native-intent.ts` never lets one
choose a screen, so none can lead around the lock.

## Android's recent apps

React Native reports no inactive state on Android. `app.config.ts` therefore makes the activity say,
from Android 10, when another one takes the front, such as recent apps, and the presence adapter
reads that as inactive. Android sends no report about an activity that was never the top one, and
the activity drops one that comes before React Native starts, so Fidy counts as in front until the
next report or pause.

In split screen, or in a floating window, the activity always says that it is in front, so Fidy
stays visible and does not count as away while the User works in the app beside it. Android gives
Fidy no sign when recent apps opens from split screen, so the card shows Fidy's content until the
User goes elsewhere. On Android 7 to 9 the system pauses the unused half, so it does count as away.

`Cover` draws itself in a window of its own, because an open menu is a window too and would float
over a plain view. The content takes at least the height of the screen, because Android first
measures that window without the system bars. The logo and the tití are also in the activity's
window under it, because Android draws the activity first when the window grows out of split screen
or shrinks into recent apps. A menu left open is still open after a short absence.

For later visits Android keeps a picture that it takes itself, without waiting for the cover.
`app.config.ts` turns that picture off: from Android 13 with `setRecentsScreenshotEnabled(false)`,
and on older versions with `FLAG_SECURE`, which also blocks screenshots of Fidy. That card shows a
plain background instead of the logo and the tití.

## The blurred picture

`assets/lock` holds one picture per platform and color scheme. Each is a screenshot of Inicio with
the `full` fixture ledger, on an iPhone 17 and on the 1080 by 2400 emulator of CI, with the status
bar painted over in the canvas color, scaled to 402 pixels wide, blurred with a Gaussian sigma of 9
and scaled down to 201. Make them again when Inicio changes its layout.

## Services

`app.config.ts` raises `androidx.biometric` to 1.4.0. The version that `expo-local-authentication` brings
asks `androidx.core` for enrolled fingerprints on Android 7 to 9, and `androidx.core` always answers
that there are none from 1.18, so those phones would never be offered the lock.

`Biometrics` and `OfferAnswer` are the feature's seams. `biometrics.adapter.ts` uses
`expo-local-authentication` and `offer-answer.adapter.ts` keeps the answer in secure storage.
`presence.adapter.ts` implements no service: it calls the model when the app comes to the front or
leaves it, as the `presence` command does, and `app-runtime.ts` runs it once, outside React, so
nothing the navigator does can stop it. Headlessly, `biometrics.fixture.ts` plays the sensor, and
`presence active` stands for opening the app or coming back to it.

Commands: `unlock`, `offer <accept|decline>`, `protection <on|off>`, `presence
<active|inactive|background>`, and headless only `sensor <match|mismatch|cancel|wait|unenrolled>`.
`open ajustes` opens Ajustes and `open` with any tab leaves it.
