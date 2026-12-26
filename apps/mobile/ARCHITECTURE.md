# Fidy app architecture

`apps/mobile` is the Fidy app for iOS and Android. It is built with Expo and React Native and talks
to the server through the same public client declarations as the web and CLI. Read the repository
[architecture](../../ARCHITECTURE.md) for cross-application boundaries, and ADRs
[0066](../../docs/adr/0066-fidy-app-carries-the-websession-as-a-bearer.md) and
[0069](../../docs/adr/0069-the-fidy-app-runs-headlessly-for-agents.md) for the decisions below.

## Ownership

| Area             | Responsibility                                                                                                                                                                            |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/app`        | Expo Router routes; composes features only                                                                                                                                                |
| `src/features/*` | One vertical slice each: model, Atom state, screen, native adapters and `FEATURE.md`                                                                                                      |
| `src/session`    | The app's WebSession owner, the bearer's custody and unlock gate, their secure-storage seam and its native adapter, and the API client signed-in features share                           |
| `src/transport`  | Bearer HTTP policy beneath the `@fidy/server` clients: deadline, response bound, bearer                                                                                                   |
| `src/commands`   | The command catalog plus the login, provider, Apple, WhatsApp, opened page and sensor fixtures, shared by tests, CLI and remote mode                                                      |
| `src/navigation` | The route table shared by Expo Router, the CLI and remote mode, and the `Navigator` service                                                                                               |
| `src/bridge`     | The development-only remote bridge that runs catalog commands sent by `fidy-app --remote`                                                                                                 |
| `src/native`     | Native composition only: runtime, entry, provider, bridge loader, host and polyfills; `intl-polyfills.ts` also rejoins the `GMT-05:00` that iOS splits, or Effect reads every zone as UTC |
| `src/ui`         | The Fidy kit, tokens mirrored from `design/tokens.css`, and charts                                                                                                                        |
| `cli`            | The `fidy-app` host process and its command-line client                                                                                                                                   |

Features import each other only through `feature.tsx` for screens, or `contract.ts` and `model.ts`
for headless behavior. Session, transport and UI never import features, commands, the bridge or
native composition. Only `src/app`, `src/native`, `*.tsx` files and `*.adapter.ts` files import
React, React Native, Expo or chart libraries. Every other `.ts` file under `src/` is headless: it
never imports `*.tsx`, `*.adapter.ts` or `src/native/**`, and only `src/native/**` imports
`*.adapter.ts`. Development fixtures that must never reach a store build are named `*.fixture.ts`;
only the command catalog, the development bridge and the headless runtime may import them.
Cross-directory imports use the `@/` alias for `src/`, while same-directory imports stay relative
(`./name`). Import siblings inside a route group such as `src/app/(tabs)/` through `@/`: relative
sibling imports there are reported by `lint:deps`. `lint:deps` enforces these rules.
The slice that uses a native integration owns its Effect service; its React Native or Expo
implementation is the `<name>.adapter.ts` beside the seam, and `src/native/runtime.ts` supplies it
to the native runtime. An adapter that only reports system events has no service: it calls the slice's
model, and `src/native/app-runtime.ts` runs it.
Money is formatted by the server's `@fidy/server/money` publication, the same exact formatter the
web uses, so an amount reads identically on every client.
The app uses the workspace's single React version, inside React Native's peer range: React-peering
packages such as `@effect/atom-react` are hoisted and shared, so a second React copy breaks hooks.

## Headless runtime

Behavior runs without React Native or Expo. Screens render Atom state and invoke actions; they own
no business behavior. `src/runtime.ts` composes the headless app: in-memory secure storage, the
native HTTP client, and fake native services. The `fidy-app` CLI boots that runtime under Bun so
tests and agents drive the app through the same commands in milliseconds:

```text
bun run dev:app                 # local server with fixture Users alice and bob
bun run fidy-app host           # one persistent runtime on a private Unix socket
bun run fidy-app sensor match
bun run fidy-app login --as alice
bun run fidy-app offer accept
bun run fidy-app open ajustes
bun run fidy-app state
bun run fidy-app logout
bun run fidy-app open movimientos
bun run fidy-app period last-month
bun run fidy-app more
bun run fidy-app refresh
bun run fidy-app open registrar
bun run fidy-app draft --direction outflow --amount 45.000 --day today --counterparty "El Corral"
bun run fidy-app detail category
bun run fidy-app record
bun run fidy-app retry-recording
bun run fidy-app hide-failure <retryKey>
bun run fidy-app seed --as alice --ledger full
bun run fidy-app login --as alice
bun run fidy-app focus COP <CategoryId>
bun run fidy-app logout
bun run fidy-app recover
bun run fidy-app intent signup
bun run fidy-app retry-disclosure
bun run fidy-app privacy-policy
bun run fidy-app consent accept
bun run fidy-app continue google --as new
bun run fidy-app copy-recovery-code
bun run fidy-app saved
bun run fidy-app logout
bun run fidy-app continue whatsapp --as dismiss
bun run fidy-app reopen-whatsapp
bun run fidy-app cancel
bun run fidy-app continue whatsapp --as alice
```

`login --as` approves a BrowserLoginPairing through a seam that exists only in the local server
script. The same seam seeds a fixture User's ledger for screens that need data:
`bun run fidy-app seed --as alice --ledger full` (`full`, `worst-case` or `history`, once per
server run; `history` has more transactions than one page).
`continue <provider> --as` runs the real provider login: the local server's fixture provider
plays Apple, Google or Microsoft and approves as the named User (`new` signs up, `deny` refuses,
`dismiss` closes the sheet). `continue whatsapp --as` sends the WhatsApp message and taps the matching
number as `alice` or `bob`; `dismiss` leaves the app waiting with its code, and `cancel` returns to
login. See the [authentication feature](src/features/authentication/FEATURE.md).
`sensor` enrolls the headless phone's biometrics and sets what the sensor answers; the unlock offer
follows only a login made after it. `presence` moves the app to the background and back; see the
[app lock](src/features/app-lock/FEATURE.md).
`LoginApproval` supplies that approval step to the WebSession owner, which then redeems the pairing
exactly as in production. Stopping `dev:app` and running `fidy-app --remote period this-month` shows
the Dashboard failure state.

## Remote mode

`fidy-app --remote <command>` runs the same catalog commands inside a development build on a
simulator or emulator, so an agent can drive the real screens and take screenshots:

```text
bun run dev:app
bunx expo start --dev-client      # in apps/mobile, with the development build installed
bun run fidy-app --remote login --as alice
bun run fidy-app --remote open inicio
bun run fidy-app --remote state
```

`bun run smoke ios` (or `android`) drives login, a refused login, Inicio, leaving Ajustes, recording
a Transaction, WhatsApp login, a WhatsApp login refused with another number, signup, and turning on
unlock, staying locked and unlocking through the real screens with Maestro; on a simulator the
system sheet opens the local fixture provider. On iOS it resets the simulator's keychain and enrolls
Face ID. On Android it sets the PIN `1111` and enrolls a fingerprint through the system settings,
then removes both. Simulators have no WhatsApp, so its button opens the browser; the flow returns to
the app and approves the code on screen through the fixture server.

The CLI listens on `127.0.0.1:4178`; the app's bridge connects to it, runs the command and replies
with the same `AppState` as headless mode. Login approval is forwarded back to the CLI, which
approves through the fixture seam. The bridge reconnects every second for as long as the
development build runs, so a CLI started later still finds the app. An Android device reaches Metro,
the API, the fixtures and the CLI through `adb reverse` on ports 8081, 4176, 4177 and 4178, which
works before the device has a network. The CI emulator has 4 GB of RAM because `adbd` sends each packet
from one contiguous 128 KB block; with the default 2.5 GB that allocation can fail and drop every `adb`
connection. The bridge exposes financial state, so it is loaded only behind `__DEV__`;
`bun run check:store-bundle` exports production iOS and Android bundles and fails if either contains
it, after proving a development bundle does. Development builds read the API from the local server;
store builds read `extra.apiOrigin` from `app.config.ts`.

React Native's fetch exposes no response body stream, so `src/transport` bounds a native response
after buffering it; a `Content-Length` over the bound is refused before reading. Headless reads
stream and are refused as soon as the bound is crossed.

## WebSession custody

The app carries its WebSession as `Authorization: Bearer`. The bearer is returned once by
`/app/pairings/redeem` and lives only in secure storage: never in an Atom, plain storage, logs,
command arguments, URLs or caches. When the User turns on unlock, the app uses it only after the phone
confirms the User, except to log out. Logout revokes the WebSession on the server, deletes the bearer
and replaces the Atom registry so no session-bound state survives. Reading state reloads the User,
so a `401` after server-side expiry, revocation, erasure or Consent withdrawal retires the session
the same way. Recordings not yet saved are stored beside the bearer and
deleted with it. The app never holds a PAT or an OAuthConnection. The Directory records which carrier
each WebSession was issued to, so an app WebSession is refused as a browser cookie and a browser
WebSession as a bearer. Operations that declare the browser as their only WebSession carrier, such as
PAT and CLI pairing management, email replacement and BackupRecoveryCode rotation, refuse the app
bearer.
