# One privacy rule and a slice-major server tree

- **Status:** Accepted
- **Date:** 2026-12-14
- **Supersedes:** [ADR 0031](0031-published-owner-interfaces-and-visible-internals.md) in full, and
  the layer-major source tree of
  [ADR 0003](0003-layer-major-core-shell-and-slice-ownership.md). ADR 0003's ownership rule, "a
  slice owns data; a process coordinates slices", stands.

The server's layout cost more than it protected. A slice was spread over up to eight directories
in three layer trees and two test mirrors. The Published Trio rules needed a 1,198-line
export-provenance checker, and 227 exports existed only to satisfy it by wrapping a private
function in an identical public one. We replace the Trio rules with one privacy rule, then move
every slice into one directory where a file's name states its role.

## Decision

### One privacy rule

A slice's `internal/` directories are importable only from that slice. Every other production file
in the slice is part of its interface, and an interface file may re-export a private value. The
names `contract.ts`, `operations.ts` and `runtime.ts` carry no rule. While the layer trees still
exist, a slice is identified by its directory name across all of them.

### One directory per slice

```text
apps/server/src/
  api.ts                 the one canonical API assembly
  client.ts              browser and CLI publication
  workers/               Worker entrypoints
  kernel/                Money, product context and time
  test-support/          shared test harnesses
  <slice>/
    *.pure.ts            pure schemas and decisions
    declarations.ts      HTTP groups, operation policy, wire schemas
    <other root files>   the slice's server interface
    internal/            private implementation
    *.pure.test.ts       tests of pure files
    *.test.ts            tests that need no platform
    *.adapter.test.ts    tests that run against the platform stand-in
    FEATURE.md
```

Files move one-to-one. Two files are never merged into a single interface file, and no slice has
an `index.ts`.

### Rules

1. **Privacy.** Nothing outside `src/<slice>/` imports `src/<slice>/**/internal/**`.
2. **Purity.** A `*.pure.ts` file imports only `*.pure.ts` files and the pure parts of `effect`.
   The mutation gate and the fast pure tests select files by this suffix.
3. **Browser safety.** `declarations.ts`, `api.ts` and `client.ts` import only each other,
   `*.pure.ts` files and `effect`. The browser bundle check stays as the proof.
4. **Roots.** Nothing imports `workers/**`. Slices never import `client.ts`.
5. **Hygiene.** Production code never imports test code or `test-support/`. No dependency cycles.

## Considered options

Four designs were produced independently from the same brief.

- **Keep the three trees and only loosen the rules.** Cheapest, and it is the first step of this
  decision, but a slice still spans eight directories.
- **One interface file per slice (`index.ts`).** Rejected: merged by name, 58 of 75 slices form
  one mutually dependent group, so a single interface file turns every such pair into a file
  cycle. Today's layers are what keep the file graph acyclic; one-to-one moves preserve that.
- **Workspace packages per domain area.** Rejected: 64 imports point against any total order, and
  fixing them needs ports that have a single adapter.
- **A strict rule that every file with only pure imports must be named `*.pure.ts`.** Not adopted
  now: it would put about 3,100 more lines under the 100% mutation gate. It can be added later.

## Consequences

- No tool checks that runtime construction happens only at composition, or that an interface file
  exposes no private row or provider type. Code review owns both.
- Purity and browser safety become properties of a file name that the import graph must agree
  with, instead of properties of a directory.
- Table definitions stay in the User store's ordered migration ledger. Its steps and triggers span
  several slices' tables, so splitting them by owner is a separate decision.
- A port exists only where a test adapter exists. SQLite and the Workers runtime are substituted
  locally and get no port.
- The number of slices does not change here. The cyclic group suggests there are fewer real slices
  than directories; merging them is separate work.
