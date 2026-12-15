# Fidy app architecture

`apps/mobile` is the Fidy app for iOS and Android. It is built with Expo and React Native and talks
to the server through the same public client declarations as the web and CLI. Read the repository
[architecture](../../ARCHITECTURE.md) for cross-application boundaries, and ADRs
[0066](../../docs/adr/0066-fidy-app-carries-the-websession-as-a-bearer.md) and
[0069](../../docs/adr/0069-the-fidy-app-runs-headlessly-for-agents.md) for the decisions below.

## Ownership

| Area             | Responsibility                                                                               |
| ---------------- | -------------------------------------------------------------------------------------------- |
| `src/app`        | Expo Router routes; composes features only                                                   |
| `src/features/*` | One vertical slice each: screens, Atom state, commands, its native adapters and `FEATURE.md` |
| `src/session`    | The app's WebSession owner and its secure-storage service                                    |
| `src/transport`  | Bearer HTTP policy beneath the `@fidy/server` clients: deadline, response bound, bearer      |
| `src/driver`     | The command catalog and fixture approval shared by tests, the CLI and remote mode            |
| `src/ui`         | The Fidy kit, tokens and charts                                                              |
| `cli`            | The `fidy-app` host process and its command-line client                                      |

Features import each other only through `feature.tsx`. Session, transport and UI never import
features. A native adapter lives in the slice that uses it as an Effect service and moves to a
shared owner only when a second slice needs it.

## Headless runtime

Behavior runs without React Native or Expo. Screens render Atom state and invoke actions; they own
no business behavior. `src/runtime.ts` composes the headless app: in-memory secure storage, the
native HTTP client, and fake native services. The `fidy-app` CLI boots that runtime under Bun so
tests and agents drive the app through the same commands in milliseconds:

```text
bun run dev:app                 # local server with fixture Users alice and bob
bun run fidy-app host           # one persistent runtime on a private Unix socket
bun run fidy-app login --as alice
bun run fidy-app state
bun run fidy-app logout
```

`login --as` approves a BrowserLoginPairing through a seam that exists only in the local server
script. The driver supplies that approval step to the WebSession owner, which then redeems the
pairing exactly as in production.

## WebSession custody

The app carries its WebSession as `Authorization: Bearer`. The bearer is returned once by
`/app/pairings/redeem` and lives only in secure storage: never in an Atom, plain storage, logs,
command arguments, URLs or caches. Logout revokes the WebSession on the server, deletes the bearer
and replaces the Atom registry so no session-bound state survives. Reading state reloads the User,
so a `401` after server-side expiry, revocation, erasure or Consent withdrawal retires the session
the same way. The app never holds a PAT or an OAuthConnection. The Directory records which carrier
each WebSession was issued to, so an app WebSession is refused as a browser cookie and a browser
WebSession as a bearer. Operations that declare the browser as their only WebSession carrier, such as
PAT and CLI pairing management, email replacement and BackupRecoveryCode rotation, refuse the app
bearer.
