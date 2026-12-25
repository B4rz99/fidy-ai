# Recurring planning alongside historical detection

- **Status:** Accepted for implementation from the User-approved local recurring-view specification
- **Date:** 2026-10-14

## Context

[ADR 0032](0032-deterministic-recurring-charge-detection.md) defines historical monthly charge evidence. Users also need editable
expectations, income and transfers, nonmonthly schedules, and payment tracking. Reusing RecurringSeries for
those meanings would confuse observed history with an active commitment and rewrite frozen reports.

## Decision

Introduce RecurringPlan and RecurringOccurrence as separate concepts. Dates are local to the
plan's IANA time zone; short months clamp without losing the original anchor. Exact Money stays
separate by Currency. Manual tracking never creates financial Transactions. Transaction association
uses only the Transaction owner's effective facts, and remains distinct from Reconciliation.

One User-owned revision-bound document retains bounded planning state. The existing coordinated
canonical unit commits state and metadata Audit together under live authority. Queries derive
future expectations and unique exact fixed-amount associations observationally. Explicit writes
snapshot effective completions before changing plans or allocations; incomplete bounded reads
cannot establish a safe allocation and refuse the edit. That bound counts only Transactions with the
exact Money and direction an open occurrence expects, because no other Transaction can complete one;
the rest of a busy month never refuses an edit. Invalidated associations require review:
their retained Transaction identity and original occurrence allocation remain reserved for automatic
matching while their invalid contribution is removed from totals. Workspace observations expose
ambiguous matching through `matchesComplete` without projecting a guessed completion; complete
ambiguous facts still permit an explicit revision-bound association.

Historical detection, its confirmation and discovery semantics, and frozen digest reports remain
unchanged. A reviewed suggestion can create or link a plan, but cannot silently rewrite it. Accounts
remain optional and unavailable until an authoritative Account domain exists. Tracking does not
execute payments, cancel services or add reminders.

## Consequences

Browser and authorized agents share canonical capabilities and revision conflicts. A finite document
and bounded effective-fact reads can refuse further work rather than claim incomplete totals or
allocate ambiguous facts. These limits must remain visible; they must never truncate a complete
monthly result silently. This scoped addition extends planning without amending the [historical detector](0032-deterministic-recurring-charge-detection.md).

A coordinated plan edit materializes the effective completed occurrences before its
revision-checked update. Incomplete reads cannot establish a safe allocation boundary.
A new competing plan or a backdated schedule change cannot rewrite completed history.
