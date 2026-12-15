# Architecture

Fidy is one domain model served through web, CLI, MCP and a hosted agent. This document describes
system ownership, runtime topology and cross-application boundaries.

Architecture documents cover responsibilities, dependencies, trust boundaries and durable design
choices. Keep feature behavior in owner-local `FEATURE.md` files, design rationale in ADRs,
procedures in guides and runbooks, and implementation evidence with the relevant issue or PR.

## System ownership

| Application                                       | Responsibility                                                                    |
| ------------------------------------------------- | --------------------------------------------------------------------------------- |
| [Server](apps/server/ARCHITECTURE.md)             | Domain model, canonical operations, provider integration and Cloudflare execution |
| [Web](apps/web/ARCHITECTURE.md)                   | Product UI and browser interactions                                               |
| [Mobile](apps/mobile/ARCHITECTURE.md)             | Fidy iOS and Android app and its headless `fidy-app` runtime                      |
| [CLI](apps/cli/ARCHITECTURE.md)                   | Terminal client and local credential custody                                      |
| [Docs](apps/docs/ARCHITECTURE.md)                 | Public customer and User-owned-agent guides and API reference                     |
| [Site](apps/site/ARCHITECTURE.md)                 | Public marketing, legal documents and discovery                                   |
| [Infrastructure](infra/cloudflare/alchemy.run.ts) | Deployment topology, resource wiring and edge policy                              |

The workspace owns shared dependencies, tooling and CI.

## Production boundary

Public Ingress routes browser, app, CLI, MCP and provider requests to private Core. Core resolves pre-User proofs and routing keys through Directory. Each registered User has one SQLite Durable Object for financial facts, live authority, accountable reads and atomic mutations. Pricing publishes shared terms, Maintenance records bounded owner discovery, and Erasure holds independent custody evidence. Web, marketing and customer documentation have separate Workers.

```mermaid
flowchart LR
  Clients[Web / App / CLI / MCP / callbacks] --> Ingress[Public Ingress]
  Ingress --> Core[Private Core]
  Core --> Directory[(Directory)]
  Core --> User[(User)]
  Core --> Pricing[(Pricing)]
  Core --> Erasure[(Erasure)]
  Cron[Core minute Cron] --> Maintenance[(Maintenance)]
  Maintenance --> User
  Core --> Background[Queues and Workflows]
  Background --> User
  User --> R2[Private files and approved samples]
```

User alarms resume retained intent, recover missed queue handoffs and reconcile provider outcomes. R2 holds bytes separately from SQLite. Cloudflare Email Routing delivers every `fidymail.com` address to the private forwarded Email Worker, which admits only email from supported senders. [Email capture decision](docs/adr/0064-whatsapp-first-onboarding-and-email-capture.md) The addressed User processes and expires eligible private Email. Local development uses the application Worker entrypoints and native SQLite bindings. [Storage ownership decision](docs/adr/0041-per-user-durable-object-storage-direction.md)

## Cross-application contract

The server declares canonical operations once. HTTP clients, MCP and hosted tools derive from those
declarations and share owner behavior and authorization. Web, Mobile and CLI consume browser-safe
contracts and published transport resources. Dedicated authentication, payment, privacy and delivery
transports retain their own authority boundaries. WebSessions, PATs and OAuth agent grants remain
distinct credentials. The app carries its WebSession as a bearer; web-session-only operations admit
only the browser cookie carrier.

A slice's `internal/` directories are importable only from that slice; its other production files
form its interface and may re-export private values. Domain code stays independent of native
adapters, and consumers cannot depend on another slice's private implementation. See
[one privacy rule](docs/adr/0070-one-privacy-rule-and-a-slice-major-server-tree.md) and
[contract generation](docs/server-contract-artifacts.md).

## State and delivery

User-scoped database units commit owner changes, live authority checks and accountability together.
External calls and object storage require retained intent and reconciliation across that boundary.
Acceptance of work is distinct from completed delivery or verified provider settlement.

## Further reading

- [Glossary](GLOSSARY.md): domain vocabulary.
- [Coding standards](CODING_STANDARDS.md) and [security standards](SECURITY_STANDARDS.md): shared invariants.
- [ADRs](docs/adr/): design decisions and tradeoffs.
- [Production runbook](docs/operations/production-releases.md): release and rollback procedures.
