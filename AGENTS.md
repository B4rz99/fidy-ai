# fidy-ai

fidy-ai has not been released, it is in development phase. Any backward compatibility or anything similar to that is completely unnecessary.

## Agent skills

### Codex cloud workers

For Debian-based Codex cloud setup and native CLI test sessions, see
[`docs/agents/codex-cloud.md`](docs/agents/codex-cloud.md).

### Issue tracker

Issues and PRDs live as **GitHub issues** in `B4rz99/fidy-ai`, managed via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Domain docs

**Single-context**: one `GLOSSARY.md` at the repo root, with ADRs in `docs/adr/`. See `docs/agents/domain.md`.

## Architecture and conventions

### Documentation

Keep durable decisions and repeatable procedures in the repository; put dated research, implementation reports and performance
evidence with the relevant GitHub issue or PR, and generated measurements in ignored test results.

Before writing code, always read:

- **`GLOSSARY.md`** — the ubiquitous language. Use these terms; avoid the listed synonyms.
- **`ARCHITECTURE.md`** — the system shape and cross-application boundaries.
- **`CODING_STANDARDS.md`** — code conventions and judgment-based review rules; mechanical checks
  run through `scripts/verify.ts`.
- **`SECURITY_STANDARDS.md`** — the mandatory security review invariants.

Then read the architecture document for every application the change touches:

- **`apps/server/ARCHITECTURE.md`** for server changes.
- **`apps/web/ARCHITECTURE.md`** for web changes.
- **Both application documents** for cross-application changes.

## Feedback loop

This repository runs oxlint, `tsc` and Vitest through Bun scripts. It does not use Vite+ (`vp`).
oxlint and Vitest detect agents and shorten their own output, so do not set `reporters` or pass
`--reporter`.

After each edit, run the lines that match it from the repository root, in this order:

```bash
bunx oxlint --config .oxlintrc.json --type-aware <edited files>
bun run --cwd apps/web test --since-last-run
bun run --cwd apps/server test:coverage --coverage.enabled=false --since-last-run
bun run --cwd apps/server test:cloudflare src/<slice>
bunx tsc --build --checkers 1
```

- `--since-last-run` is experimental and sees only modules that Vitest loaded. It misses server
  source bundled into Workers and any file a test reads from disk, such as a fixture.
- Drop the flag and run the whole suite after editing such a file, when unsure, or when it prints
  "No changed files found". That message exits 0 and proves nothing.
- For server source, always run the slice's `test:cloudflare` tests too. Other slices that use the
  code are covered only by the gate below. A slice without adapter tests, such as `kernel`, exits 1
  with "No test files found"; leave it to the gate.
- Never pass `--since-last-run` to `test:cloudflare`, `apps/cli`, `apps/mobile` or
  `infra/cloudflare`, whose tests start processes or Workers. Run those by path or in full.
- Put path filters before `--since-last-run`. A path after it is ignored and the whole suite runs.
- Use `--last-failed` only to retry known failures, never to select tests after a new edit.

Before finishing, run the complete gate. Fix every failure your change causes, and report any that
also fails without it. The gate covers lint, formatting, types, module graph, generated contracts,
builds, and the unit, adapter and infrastructure suites. Type-aware lint and the module graph fail on
a fresh checkout without the install, which CI runs as its own step:

```bash
bun install --cwd tools/mcp-inspector --frozen-lockfile
bun run verify
```

## Source-backed references

For Effect, Alchemy, React, or drag-and-drop work, consult the relevant topic in
[`.patterns/INDEX.md`](.patterns/INDEX.md) before coding. Verify APIs and behavior against its
upstream checkout rather than memory.
