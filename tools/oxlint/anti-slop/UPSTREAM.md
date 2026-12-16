# Upstream

- Source: https://github.com/k-mistele/anti-slop
- Commit: `13b020367525e8c6efe6cede8f387697b2a8d907` (2026-11-19). Copied from its `src/` by `.agents/skills/install-anti-slop/scripts/install.mjs` at that commit, without the `*.test.ts` files.
- Registered plugins in `.oxlintrc.json`: `index.ts` (`anti-slop`), `effect/index.ts` (`anti-slop-effect`), `plugins/landmines.ts`, `plugins/ai-guard.ts`, `plugins/enfect.ts` and `plugins/effect.ts`.
- `vendor/eslint-stylistic/` keeps its own `LICENSE` and `UPSTREAM.md`.

## Deviations

- `xstate/` is not copied.
- The diff rules (`diff-rules/`) are copied but not registered.
- The verification-integrity check is removed locally: `integrity/` is not copied, and no root script, pre-push hook, or CI step runs it. Pull-request review covers deleted checks and tests instead (#2595).
- `jev/`, `martinfowler/jev-rules.ts`, and `martinfowler/jev-plugin.ts` are not copied, and the `oxlint-plugin-jev` fork is not vendored. Their review questions live in `CODING_STANDARDS.md` for adversarial review instead.
- `anti-slop/no-unknown-parameters` is not enabled.
- `plugins/landmines.ts` imports `@interfere/landmines` from its package root: 0.4.0 removed the `/testing` subpath the upstream wrapper still names.
- `max-lines-per-function` sets `skipBlankLines`, so the blank lines `anti-slop/require-readable-spacing` adds do not count.
- Overrides at the end of `.oxlintrc.json` turn off rules for code areas that still have findings. Each cleanup PR deletes one of them (#2374).
