# App lock

Unlocking Fidy with Face ID, Touch ID or a fingerprint, the cover that hides the app in the app
switcher, and Ajustes. `AppLockModel` owns `appLockAtom`; the screens only render it and call the
model.

## The gate

- Unlock is off by default. State and commands call the setting protection. When it is on,
  `BearerCustody` in `src/session` gives transport no bearer until the phone confirms the User in
  this run of the app, so a locked app asks the server for nothing. The gate is a check on this
  phone. The server never hears about it, and it never counts as authority or freshness.
- Fidy locks when it opens and after one minute or more out of the front, which includes the app
  switcher, Control Center and a call, but not a system sheet that Fidy opened. When the phone's
  prompt closes before Fidy is back in front, the minute starts then. When it locks for one of these
  reasons, Fidy asks for the biometric check once, as soon as it is in front. After a check that is
  cancelled, fails or is dropped, only the button asks again, until another minute away locks Fidy
  anew. Custody closes the gate by itself after the minute, so a request that wakes up before the
  lock is on screen gets no bearer. The time away is the longer of the phone's clock and its
  monotonic clock, and a clock set back locks at once. Neither clock covers one case: the monotonic
  clock stops while the phone sleeps, so someone with the phone's passcode who sets the clock to the
  minute after the User left keeps Fidy open.
- The phone answers for any face or fingerprint enrolled on it at that moment. Someone with the
  passcode can enroll their own and unlock Fidy.
- When secure storage cannot be read, nothing uses the bearer, the last known setting still locks,
  and logging out fails instead of claiming that the session ended. The last known setting also
  locks when the phone loses the stored session without a logout; the next unlock then ends the
  session in the app and shows the login. When the first read of the stored session after the check
  fails, Fidy locks again, says "No pudimos confirmar que eres tú" and waits for the button. A read
  that fails later, while the User is loading, shows the login although the session is still stored.
- Logging out is the only use of the stored bearer while the app is locked. It revokes the
  WebSession, so a User who cannot pass the gate can still leave.
- Only biometrics unlock Fidy. The phone's passcode does not, and on Android neither does face
  unlock that the system rates below strong.

## Screens

- **Offer.** A login or signup on a phone with biometrics enrolled ends in "Protege Fidy con Face
  ID", after the recovery code of a signup is saved. "Ahora no" is remembered on the phone and the
  offer does not return; Ajustes can still turn unlock on. Biometrics enrolled later in the same run
  bring only the toggle. A cancelled confirmation leaves the offer as it was, and a failed one says
  "No pudimos confirmar que eres tú". "Ahora no" also gives up on a prompt still on its way, and so
  does leaving Ajustes: a later answer changes nothing.
- **Lock.** "Desbloquea Fidy" asks for the biometric check at once and again with its button. A
  cancelled check shows no notice. iOS shows its own "Cara no reconocida" with a retry, so Fidy's
  notice appears when the phone gives up. After the check passes on opening, the cover shows a
  spinner until Inicio is in view. Inicio appears without sliding in, because the login screen is
  mounted under the lock. A prompt still unanswered when Fidy comes back from the background counts
  as cancelled, because Android can drop it without an answer. Fidy closes it on Android, ignores a
  later answer, and the button asks again.
- **Cover.** Only the logo and the tití, whenever Fidy is not in front, with unlock on or off. iOS
  reports the app as inactive both in the app switcher and behind a system sheet. Behind the
  biometric prompt the screen stays visible. Once the User is confirmed on the lock or the offer,
  the cover shows until the prompt is gone and Fidy is in front, so Inicio never appears while iOS
  could open the app switcher over it. Any other prompt that closes, such as a cancelled or failed
  one or a confirmed change in Ajustes, leaves its own screen in view until the next change, because
  covering it would blink every time; the lock, the offer and Ajustes show no financial content.
  Behind a login provider's sheet the login stays visible while that sheet is open and there is no
  User or recovery code to show. On iOS a web page that Fidy opens, such as web recovery, covers the
  cover too, so the app switcher shows that page.
- **Ajustes.** The profile button in Inicio opens it. The toggle appears only with biometrics
  enrolled, asks for the check to turn unlock on or off, and keeps its value when that is cancelled
  or fails. "Cerrar sesión" acts at once and turns unlock off, so the next login offers it again
  unless the User once said "Ahora no". It reads "Cerrando sesión…" while the server answers, and
  tapping it again does nothing. If the server cannot be reached, the session stays and the screen
  says "No pudimos cerrar sesión" until the User tries something else, closes Ajustes or leaves Fidy
  with the notice in view. A logout that fails anywhere else, or while Fidy is covered, says so the
  next time Ajustes or the lock is in view. A tap anywhere on the row changes the toggle, and a
  failed check there shows no notice.

The system prompt says "Desbloquea Fidy" on the lock and "Confirma que eres tú" when the User
changes the setting; Face ID shows neither.

Screen readers move to the heading of the offer and the lock when they appear, and what is under
them or the cover is hidden from them. On Android `OverScreens` draws all three in a window of their
own, with the logo and the tití under it in the activity's window, because Android draws the
activity first when the window grows out of split screen or shrinks into recent apps. Keyboard focus
and screen readers stay in the upper window, Inicio keeps its scroll position under it, and Back
leaves Fidy instead of moving the screens below. `ScreensOverlaid` closes an open menu on Android,
as iOS does by itself. Android removes the menu's window only once recent apps closes, and until
then the upper window covers it.

The navigator swaps the login and Inicio after React removes what covered them, and until then it
draws the screen that is leaving: the login after an unlock, or the amounts after logging out from
the lock. `holdCover` therefore keeps the cover until the navigator reports that the next screen is
in view.

The texts say Face ID, Touch ID or, on Android, "huella".

## Android's recent apps

React Native reports no inactive state on Android. `app.config.ts` therefore makes the activity say,
from Android 10, when another one takes the front, such as recent apps or the other half of a split
screen, and the presence adapter reads that as inactive, so the card of a Fidy just left shows the
cover, as on iOS. React Native reports active whenever the activity resumes, even beside the app the
User is using, so the adapter counts Fidy as in front only while its activity is the top one. It
remembers the last report while Android creates the activity again, as after a change of text size.
Android sends no report about an activity that was never the top one, and the activity drops one
that comes before React Native starts. So a Fidy that opens beside the app the User is using, or
that the User leaves while it starts, counts as in front until the next report or pause. Older
versions pause the activity instead, which React Native reports as background. React Native draws
nothing while paused, so on Android 7 to 9 the half of a split screen that the User is not using
keeps showing its last content, although the gate closes on time and the lock appears when the User
touches it. Menus and the biometric prompt belong to no other activity and do not count.

For later visits Android keeps a picture that it takes itself, without waiting for the cover.
`app.config.ts` turns that picture off: from Android 13 with `setRecentsScreenshotEnabled(false)`,
and on older versions with `FLAG_SECURE`, which also blocks screenshots of Fidy. That card shows a
plain background instead of the logo and the tití.

Inicio stays mounted under the lock. From Android 13, where Fidy is not `FLAG_SECURE`, the phone's
assistant can therefore read its text when someone holding the unlocked phone calls it over the
lock, if the owner lets the assistant use the text on the screen.

## Services

`Biometrics` and `OfferAnswer` are the feature's seams. `biometrics.adapter.ts` uses
`expo-local-authentication` and `offer-answer.adapter.ts` keeps the answer in secure storage.
`presence.adapter.ts` implements no service: it calls the model when the app comes to the front or
leaves it, as the `presence` command does. The model follows the session's registries itself, so a
new session starts with its own lock state. Headlessly, `biometrics.fixture.ts` plays the sensor,
and `presence active` stands for opening the app or coming back to it.

Commands: `unlock`, `offer <accept|decline>`, `protection <on|off>`, `presence
<active|inactive|background>`, and headless only `sensor <match|mismatch|cancel|wait|unenrolled>`.
