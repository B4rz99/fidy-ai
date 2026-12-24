# Coding standards

---

## Naming

Bad names cause bugs. **A good name says what the entity is and what it is not.**

- **Precise.** `spentSoFar` beats `total`; `alreadyFired` beats `flags`.
- **Consistent.** One concept, one word, everywhere — the discipline `GLOSSARY.md` applies to domain
  terms applies to code.
- **Two or three words.** If a name needs more, it is usually carrying two ideas.
- **If it is hard to name, the design is unclear.** Naming difficulty is a signal about the entity,
  not about vocabulary. Fix the boundary rather than reaching for a longer name.

|                                        |                                                                                                                     |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| files                                  | kebab-case — `needs-review.ts`                                                                                      |
| schemas, types, classes                | PascalCase                                                                                                          |
| functions, values                      | camelCase                                                                                                           |
| pure decisions                         | verb-first — `decideAlerts`, `matchTransaction`, `applyEdit`                                                        |
| repo reads returning `Option`          | `find*` — `findBudget`                                                                                              |
| repo reads where absence is impossible | `get*`                                                                                                              |
| classless production compositions      | `Live` suffix — `PgLive`, `ApiLive`                                                                                 |
| layers assembling a test stack         | named for what they are — `ApiHarness`. `Live` marks the production assembly, so it would read as the opposite here |

---

## Comments

Express obligations in names, types, boundary validation, and behavioral tests.
Record durable design rationale in the owning ADR.

The Workspace Gate rejects new comments in JavaScript, TypeScript, Astro, HTML,
SVG, CSS, JSON, YAML, shell scripts, TOML, SQLite SQL, and Python. Existing comments are tracked by path and
content. Run `bun run lint:comments --prune` after removing comments to retire
their allowances. Use the [delete-comment skill](.agents/skills/delete-comment/SKILL.md)
for the review and migration workflow. Python inventory uses the standard library
tokenizer via Python 3.

---

## Modelling

### Make illegal states unrepresentable

Use closure-backed behavior for one-shot capabilities and validated scalar domain identities.

Beyond branded ids and refined primitives, model **cardinality and structure**: `NonEmptyArray`
where empty is illegal, `Tuple` where arity is fixed, `UniqueArray` where duplicates are, and
state-specific variants instead of one shape that permits invalid combinations. For example,
Reconciliation outcomes, the `NeedsReviewItem` lifecycle, and dashboard leaf-or-split nodes have
different legal states that a discriminated union can express directly.

Unions are cheap to handle safely because a missing case is a build failure.

**This binds the model, not the storage.** A discriminated union rarely maps cleanly onto relational
columns, so the row schema may be flatter, and the repo's decode is where the two reconcile.

### Feature storage ownership

Each feature owns a small, coherent set of tables, and every separate table must justify its existence.

A separate table earns its place through independent identity, one-to-many cardinality, a distinct
lifecycle or retention requirement, or measured query needs. Keep its owner and purpose clear.
Consolidation should reduce duplicated state and code; moving unrelated feature state into a wide
row or generic payload does not establish cohesion. Shared storage must have an explicit owner and
preserve each feature's invariants.

### Tuples

- **Fixed arity — yes.** If there are exactly three of something, do not type it as an array of
  unknown length.
- **Tuple _shape_ — the exception, with a reason.** `readonly [DateTime.Utc, DateTime.Utc]` for a
  range is worse than `{ from, to }`: nothing stops a swap, and the call site reads `range[0]`.
  Tuples earn their place where elements are genuinely positional and unnamed — `Object.entries`
  interop, SQL row shapes, Effect APIs that hand back pairs. Named struct is the default.

### Derived shapes

Build derived shapes from their canonical schemas rather than maintaining parallel definitions.

### Record keyspaces

Judge a `Record` by its actual keyspace and value contract.

- A finite `Record<FailureTag, Status>` is an exhaustive table and strengthens the contract.

### Runtime checks

- Never write generic runtime guards such as `isRecord`, `isObject`, or `isString`, including under
  another name. Use Effect's `Predicate` as the one vocabulary for lightweight refinement.
- Decode untrusted boundary values with the owning `Schema` or its derived boundary abstraction.
  Boundaries include HTTP, parsed JSON, browser storage, URLs, uploads, provider data, and database
  projections. A generic object check is refinement, not validation.
- `Predicate.isObject` proves only non-null and non-array; it also accepts class instances, `Date`,
  `Map`, and typed arrays. It does not prove that a value is a plain JSON record.
- Domain predicates are allowed when they name and fully check a meaningful invariant over
  already-decoded values, rather than disguising primitive runtime inspection.

### Other defaults

- A custom guard must check everything it claims to establish. `as const` is valid literal inference,
  not an escape from assignability.
- Use `WeakMap` only when private data must be associated with an object by identity and must not
  extend that object's lifetime.
- Decode raw input at the slice interface before passing it to a `*.pure.ts` file.
- `ReadonlyArray<T>` in **return** types.
- `Data.struct` / `Data.tuple` for value objects needing structural equality.
- Effect's own collections (`Chunk`, `HashMap`) only where they earn it. `ReadonlyArray` is the
  default; reaching for `Chunk` on a twenty-element list is cargo cult.
- Local mutation is not banned — a small accumulator inside a pure function is sometimes clearer
  than a fold.

---

## Publication and ownership

Choose the owner before adding an exported name. A slice owns its data and invariants, and a
process coordinates slices through their interfaces. A slice's `internal/` directories are
importable only from that slice; every other production file in the slice is part of its
interface and may re-export a private value. The filenames `contract.ts`, `operations.ts` and
`runtime.ts` carry no rule.

Publish only the interface the module earns. Call foreign interfaces directly. Do not add
compatibility re-exports, copy another owner's schema, expose storage or provider shapes, or move
owner behavior into a shared bucket to satisfy the graph. A real declaration cycle calls for an
ownership decision, not an exception. Keep native platform implementation behind its named module
and preserve the core/shell purity direction.

Tests exercise owner behavior or an integration seam. A slice's own tests may reach its private
implementation; foreign tests cannot. Pure schema helpers do not gain I/O authority. The graph and
its negative probes enforce import direction and privacy; review decides whether the interface is
honest. See [ADR 0070](docs/adr/0070-one-privacy-rule-and-a-slice-major-server-tree.md).

---

## Services vs plain functions

> **A `Context.Service` exists where there is something to construct, or something to substitute.
> Everything else is a plain function.**

|                                 | construct                                       | substitute                                    |                 |
| ------------------------------- | ----------------------------------------------- | --------------------------------------------- | --------------- |
| repos                           | no — the Cloudflare data adapter is the service | no — the API seam owns the binding            | plain function  |
| OpenAI · Kapso · Resend · Wompi | yes                                             | yes — hosted inference is stubbed at the edge | service + layer |
| pure files                      | no                                              | no, and the type forbids it                   | plain function  |

Repos are not services because the main thing that buys is substitution, and we have decided not to
substitute them. Thirteen unused substitution seams would sit there inviting someone to mock a repo.

### Classes only where an Effect API asks for one

`Data.TaggedError`, `Schema.ErrorClass` and `Context.Service` are all class-based, so classes are
everywhere and banning them would be nonsense. The line is what they are used **for**: declaring an
error or a service to Effect, never modelling behaviour and never sharing it by extension.

So: nothing this repo defines `extends` anything this repo defines, and two handlers that look
alike do not get an abstract base — the shared decision moves into a pure function both call. This
is the composition half of the same rule the table above states for state.

---

## Errors and absence

These decisions require review:

- **`orDie` is for defects only.** A dead connection, yes. "Budget not found", no — that is a typed
  error that must reach the API response.
- **The handler decides what an absent row means.** The repo cannot know whether a missing budget is
  a 404, an upsert, or simply an empty answer. Use `findOneOption` for `SELECT … WHERE`; `findOne`
  only where absence is genuinely impossible, such as `INSERT … RETURNING`, where it is a defect and
  dying is right.
- **Failures travel in the error channel.** Never report a failed operation as success: no
  `{ ok: false }`, `error` or `errors` field, `Either`, `Result`, `Exit`, `Error` instance, or
  `null`, `undefined`, or `Option.none()` meaning "it failed". Absence that is a normal domain
  outcome, local `Effect.result` branching that re-fails or handles each case, aggregates that
  deliberately collect per-item outcomes, and protocol encoders that serialize an error onto the
  wire are not this.
- **Recovery that discards a failure captures it.** Turning a failure into `void`, a default, or a
  fallback — `catchTag`, `catch`, `catchCause`, `orElseSucceed`, `ignore`, or similar — logs or
  reports that error in the handler or in an earlier `tapError` of the same pipeline. Recovering
  from an expected domain outcome such as not-found or a validation failure, or failing again with
  another error, is not swallowing.

---

## Promise interop

Wrapping a foreign Promise does not classify its rejection: even `Effect.tryPromise` without a
`catch` callback widens the typed failure set with `Cause.UnknownError`. The owning adapter must
choose a closed workflow failure, explicit best-effort containment, or a defect only for a genuine
invariant violation. Test any stronger non-rejection guarantee.

Interruption and rejection are separate decisions. Pass the supplied `AbortSignal` to APIs that
accept it. When an API owns a reader, process, socket, or other resource that does not observe that
signal, attach scoped cleanup and test interruption; stopping the fiber from waiting is not the same
as stopping the underlying work.

---

## Effect workflows

- **Retries are bounded and selective.** Every retry policy bounds attempts or elapsed time, and
  retries only retryable failures — through a `while`/`until` predicate or an error channel already
  narrowed to them. A bare `Schedule.exponential` or `Schedule.spaced` is unbounded. Repeating a
  successful pass is not a retry.
- **Fan-out over runtime-sized collections is bounded.** `Effect.forEach`, `Effect.all`,
  `Stream.mapEffect`, and similar operators over a collection whose size is known only at runtime,
  where each item does I/O, use a fixed numeric concurrency — never `"unbounded"` or a value derived
  from the collection's length. Fixed literal tuples or records, and omitted concurrency (sequential),
  are fine.
- **Transactions contain only storage work.** A transaction body makes no HTTP, SDK, or
  model-provider call, publishes or sends nothing, and never sleeps or backs off. External work
  happens before the transaction starts or after it commits.
- **Writes that depend on a read are atomic.** Reading a row's state or existence, then
  conditionally inserting or updating that row in a separate statement, is a race. Guard the write on
  the expected prior state, use an upsert or on-conflict clause, or claim uniquely and check the
  affected-row count. Reads used only for the response, when the write does not depend on them, are
  unaffected.
- **Caches are built once.** Construct `Cache.make`, `Effect.cached`, or a memo `Map` while
  building a layer, a service, or a module-level value, never inside an operation that runs on every
  call. Do not hand-build a TTL or in-flight cache from a `Map` plus timestamps, timers, or stored
  promises.

---

## Observability

Every new or materially changed external workflow must decide whether its latency, failures, retries,
or durable continuation need observing. If so, instrument its bounded Work at the slice interface
boundary; otherwise state why not. Keep telemetry out of pure files and report each failure once.

Every production outbound HTTP adapter applies the shared external-provider policy before execution.
Automatic client telemetry must not export full URLs, paths, queries, request or response headers, or
coordinate-bearing HTTP failures. Export only closed low-cardinality projections such as provider,
method, status class, outcome, and latency. Credential-header redaction and trace propagation are an
explicit exhaustive decision for each provider, never ambient client behaviour.

Provider response bodies are hostile resource input. Ordinary provider adapters use the published
Outbound HTTP interface, which executes a closed provider request and returns only status, explicitly
retained protocol headers, and bounded bytes. Outbound HTTP owns the raw client, destination,
credential, redirect, tracing, and streamed-byte policies; adapters, tests, scripts, and tools do not
bypass it through private internals or a shared transport helper. Bound the actual streamed byte count
before buffering, parsing JSON, or Schema decoding; `Content-Length` is only an early rejection
signal because it may be absent or dishonest. Overflow, stream failure, and interruption cancel or
release the owned body. Adapters must not receive raw responses or use direct `text`, `json`,
`arrayBuffer`, form-data, or unbounded stream collection. A provider library may receive a
reconstructed response only after its bytes have crossed Outbound HTTP's bound. Incremental
providers require a separate interface with explicit per-chunk and aggregate budgets. Classify the
response status before decoding a success schema or parsing JSON, decode an error schema only for
non-success statuses, and read each response body once.

---

## Tests

Every test must protect observable behaviour and catch a plausible defect not already caught by
another test. Otherwise delete or merge it.

UI tests must protect a Fidy workflow or contract. Do not write tests that merely prove ordinary
React rendering, prop forwarding, click/input handling, or framework lifecycle. Avoid markup
snapshots, CSS-class inventories, and assertions tied to component structure. Test independently meaningful pure decisions and Effect programs through their public interfaces.

What review looks for:

- **Every test can fail.** A test that would still pass with the behaviour in its title broken or
  removed is rejected: no assertions; assertions only on values the test itself built; a mock or
  fake asserted to return what the test configured; facts the type system already guarantees; or
  assertions only inside a loop over a possibly empty list. Assertions must observe the output,
  error, or end state the code under test produced.
- **Descriptions are behaviour sentences**, not method names: _"rejects exponent notation before
  storing Money"_ or _"rejects more fractional digits than the Currency permits"_, not
  _"Money validation"_.
- **Exercise the public interface.** Never mock an internal collaborator. Pure exported policy
  checkpoints may be tested directly, but their integration still needs API-seam coverage.
- **Expected results are independent.** Derive them from the specification or a worked example,
  never by repeating the production algorithm.
- **Assert behaviour, not inventory.** Constants, types, exports, and trivial delegation need no
  runtime test unless they are themselves a caller-visible contract.
- **Mocks arrange boundary conditions; public outcomes prove behaviour.** Mock calls alone count
  only when the external interaction is the protocol being tested.
- **Each case has a distinct failure mode.** Merge redundant examples that detect the same defect.
- **Fixtures are builders with sensible defaults**, overridden per test with only the fields that
  matter, so a reader sees immediately what the test is about.
- **Prefer a derived guard over a hand-kept list** wherever the assembled API can supply the
  operation set; use exhaustive typed probes when each operation needs explicit behavior.
- **Vitest `expect` is the default for ordinary values.** Its Effect equality testers are a no-op in
  the current beta, so use `Equal.equals` for `BigDecimal` and hashed collections. When a tagged
  error class is part of the contract, compare the whole `Exit` with `assert.deepStrictEqual` so a
  structurally identical instance of the wrong class cannot pass.

### Waiting in tests

Tests never wait on the wall clock: no sleeps, timeouts or interval polls. Await the signal that
ends the wait, and drive code that waits by time with `TestClock` or fake timers.

- **Durable Object rows:** `settledRows` and `settledCount` in `src/test-support/user-store.test-fixture.ts`
  answer once a query returns rows. Every statement the object runs, including after a response, in
  an alarm or in `waitUntil`, rechecks waiters after its transaction commits. Writes a test makes
  through `unsafeGetDurableObjectStorage` run outside the object and wake no waiter, so make them
  before waiting.
- **Fixture events:** a fixture records what it saw with `recording` and answers `?atLeast=N`. A
  stateless Worker request cannot await a promise another request resolves, because the runtime
  cancels it as hung, so stateless fixtures record into the `FixtureLedger` Durable Object.
- **Workflows:** `workflowReaches` awaits a Workflow instance status.
- **Timers inside Workers:** a platform created with `virtualTimersDeployment` holds every timer
  of a second or more until the test advances it with `advanceTimers`, after `scheduledTimers`
  confirms the timers are pending.
- **Shared runtimes:** adapter files share a process, and `runtime-pool.ts` reuses a Miniflare
  runtime after deleting every Durable Object. Finish work a test starts before it ends, release
  what a fixture holds, and register hooks inside the test file: a hook at the top level of a
  fixture module runs only for the first file that imports it.
- **Child processes:** a child signals readiness on stdout, through the test server, or by
  renaming a finished file. A child that only idles until the test kills it may keep an interval
  or a long sleep.

### Worked example: contract, not plumbing

For `Money`, test the exported schema against the Currency's declared precision:

```ts
const decoded = Schema.decodeUnknownResult(Money)({ amount: "12.345", currency: "COP" });
expect(Result.isFailure(decoded)).toBe(true);
```

This proves COP rejects more than two fractional digits. Spying on an internal decoder and asserting
that it received `"12.345"` would prove only a call path, not the `Money` contract.

### Review red flags

Treat these as prompts to check a test's seam and purpose, not blanket bans:

- It asserts call counts or order for first-party collaborators instead of caller-visible behaviour.
- It proves ordinary operation behaviour by reading SQLite or R2 behind the owning interface. Direct
  platform assertions belong in adapter/integration tests whose contract is persistence, atomicity,
  durability, or resource behaviour.
- It tests thin delegation or trivial mapping without a distinct caller-visible contract.
- It breaks on an internal refactor even though observable behaviour is unchanged.

### Test-first workflow

When using TDD, work in vertical slices: write one behaviour test, implement only enough to make it
pass, then write the next test informed by what you learned. Avoid writing a whole suite against
imagined behaviour before exercising the first slice.

---

## React

React application code is event-driven and keeps only irreducible interaction state.

- A state transition must never serve as an indirect command.
- Shared and server state belongs to Effect Atom, navigation state to TanStack Router, and local
  one-component interaction state to React. Keep each state value under exactly one owner.
- Do not store values that can be derived from props, atom data, router state, or existing local
  state. Reset interaction state through component identity and `key` where appropriate.
- If a concrete imperative integration eventually requires React synchronization, isolate it behind
  one narrow adapter and add an explicit file-scoped lint override. Do not add speculative
  exceptions or expose the synchronization mechanism to application components.

### Web feature ownership

Group web behavior by ownership and lifecycle, not merely by whether a route is public. Marketing,
audience, company, and legal pages belong to the public website surface. Login, pairing, onboarding,
and other publicly accessible product flows remain independent features.

---

## Agent-facing documentation

Presence is enforced; **voice is not**, and voice is what makes it useful.

`OpenApi.Description` flows into `/openapi.json`, which derives the MCP tool definitions and the
agent toolkit — it is what a calling agent reads at runtime, so it is product surface rather than
developer comfort. Write to an agent: what the operation does and when to reach for it, in English,
not implementation detail. Follow the voice already set by suggested operation hints.

Construct SuggestedOperations with `suggestOperation`; checkpoint every non-empty `next` by caller
scope and tier. Hints explain why the next call is worth making, in English; their schema enforces
sentence count and length.

---

## Commit messages

Use `type(scope): #123 summary` followed by one or more `-` body bullets. The `#123` immediately after
the colon is the originating GitHub issue reference; use `- Fixes #123` in the body or PR description
when merging should close the issue. Commit, pre-push, and PR-title checks read these marked lists.

Allowed types:

<!-- commit-types -->

`feat` · `fix` · `refactor` · `chore` · `docs` · `test` · `ci`

Slice scopes:

<!-- commit-scopes:slices -->

| scope          | when to use                           |
| -------------- | ------------------------------------- |
| `identity`     | users, channel identities, sessions   |
| `consent`      | consent records and revocations       |
| `transactions` | the ledger and reconciliation         |
| `categories`   | spending categories and keyword rules |
| `budgets`      | monthly caps and alerts               |
| `recurring`    | recurring series                      |
| `dashboard`    | dashboard read model                  |
| `insights`     | insight events                        |
| `ingestion`    | capture and review                    |
| `tokens`       | PATs and scopes                       |
| `audit`        | the audit trail                       |
| `transcript`   | transcript and user notes             |
| `memory`       | durable User-chosen prose             |
| `billing`      | subscriptions and payments            |

Cross-cutting scopes:

<!-- commit-scopes:cross-cutting -->

| scope        | when to use                                    |
| ------------ | ---------------------------------------------- |
| `api`        | API assembly, transport, and authorization     |
| `channels`   | vendor adapters and callbacks                  |
| `agent`      | hosted agent and its harness                   |
| `frontend`   | web app                                        |
| `cloudflare` | Worker, SQLite, DO, Queue, Workflow, R2, or AI |
| `repo`       | tooling, configuration, hooks, and CI          |
| `deps`       | dependency updates                             |
| `docs`       | documentation                                  |

## The two design smells

Both are signals to change the design, not the prose:

1. **If an interface comment cannot be written without describing the implementation, the module is
   shallow.**
2. **If a thing is hard to name, its boundary is wrong.**
