# The Fidy app runs headlessly for agents

- **Status:** Accepted
- **Date:** 2026-12-08

Agents change code in seconds but need minutes to verify a change through a simulator, because
reading the accessibility tree or screenshots to learn state and act is slow and brittle. A mobile
client that can only be checked that way cannot be built quickly by agents. The Fidy app is
therefore built so its behavior runs without its UI.

## Decision

- **Behavior lives outside the screens.** Each app feature keeps its display state and actions in
  Effect Atoms with no React, React Native or Expo imports. Screens only render that state and call
  those actions; native modules sit behind one Effect service in the feature that owns them, except
  that an adapter which only reports system events calls the feature's model instead.
- **The `fidy-app` CLI drives the app.** It boots the same runtime (WebSession owner, transport,
  feature state) under Bun against the local server, with in-memory secure storage and fake native
  services, and exposes each feature's declared commands with Schema arguments. Agents inspect
  state, navigate through the shared route table and act in milliseconds. App tests use the same
  commands.
- **Remote mode drives the real app.** The same commands reach the app running in a simulator
  through a bridge compiled only into development builds. It navigates through the router and reads
  state from the Atoms, not from the accessibility tree or screenshots. Store builds never contain
  the bridge, because it exposes financial state.
- **Fixture login exists only locally.** `--as <fixture>` approves a BrowserLoginPairing through a
  seam present only in the local server runtime; the app then redeems it as in production.

## Consequences

- Layout, gestures and animation remain outside headless checks; they are reviewed on simulator
  screenshots that remote mode sets up by command.
- Simulator UI flows shrink to a smoke flow per tab plus login and purchase.
- Adding a feature includes adding its commands to the CLI.
