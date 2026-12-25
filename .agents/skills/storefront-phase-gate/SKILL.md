---
name: storefront-phase-gate
description: >-
  Use this skill when closing or verifying a StoreFront development phase or
  milestone before committing. Runs the full repeatable gate: TypeScript, lint,
  tests, migrations, TC-01..TC-53 mapping, specialist reviews, doc sync, and
  Git diff/status inspection.
---

# StoreFront Phase Verification Gate

Execute this repeatable milestone closure checklist before declaring a phase complete or creating a milestone commit. Authoritative references: [10-development-roadmap.md](../../../docs/10-development-roadmap.md), [07-security-and-testing-strategy.md](../../../docs/07-security-and-testing-strategy.md), and [05-database-design.md](../../../docs/05-database-design.md).

## Truthfulness Rule

- **Never claim any of the 53 planned scenarios (`TC-01`–`TC-53`) passed until each has actually been implemented and executed in this milestone or verified in CI output.**
- Clearly distinguish: **Passed (executed)**, **Failed**, **Skipped / Deferred to later phase**, and **Not Yet Implemented**.
- Never fabricate benchmark metrics (e.g., the Phase 4 Redis ≥ 20% latency reduction gate requires a real reproducible `k6`/`autocannon` run recorded with hardware, dataset, `avg`, `p50`, `p95`, `p99`, and hit/miss ratios).

## Step 1 — Static Checks & Build

Run all configured checks for affected workspaces (`server/`, `client/`, or root):

1. **TypeScript compilation / typecheck:** `tsc --noEmit` (strict mode, zero `any` regressions).
2. **Linting & formatting:** ESLint + Prettier check.
3. **Production build:** Verify backend and frontend bundles build cleanly (and Docker `node:24-slim` build when CI/Docker is part of the phase).

Diagnose and fix every failure introduced by the milestone before proceeding.

## Step 2 — Automated Test Suites

Execute only against local/ephemeral test services (never production):

1. **Unit tests:** Pure domain logic, Zod schemas, `BigInt` paise & demo tax math, state-machine guards.
2. **Integration tests:** Supertest routes against real PostgreSQL 18 (+ Redis 7.4 when applicable), including negative auth/RBAC/isolation paths (`401`, `403`, `409`, `422`).
3. **Concurrency / adversarial tests** (when phase touches inventory, checkout, webhooks, expiry, cancellations, or refunds): Verify zero deadlocks, zero overselling, zero negative stock, and idempotent replay behavior.
4. **E2E / accessibility checks** (Phase 7 or UI milestones): Playwright journeys and WCAG 2.2 AA contrast/keyboard checks.

## Step 3 — Database Migration & Invariant Verification

When the milestone includes schema or persistence changes:

1. Follow `.agents/skills/storefront-db-migration/SKILL.md` (`up` $\rightarrow$ `down` $\rightarrow$ `up` on test DB).
2. Verify constraint error codes (`23503`, `23514`, `23505`) and applicable cross-row reconciliation queries from `docs/05-database-design.md` §5 (14 invariants; 0 rows = healthy).

## Step 4 — Documented Test Case Mapping (`TC-01`–`TC-53`)

List every `TC-*` scenario in scope for the current phase from `docs/07-security-and-testing-strategy.md` §2.2:

| Scenario ID | Automated Test Path / Evidence | Status (`Executed Pass` / `Fail` / `Not Run`) | Notes |
|---|---|---|---|

- Do not mark out-of-phase or unimplemented scenarios as passed.

## Step 5 — Specialist Read-Only Reviews

Invoke at most **two read-only specialists concurrently** when relevant to the diff (respecting the ~5.7 GiB RAM limit):

- Schema, SQL, locks, inventory, money, or ledger changes $\rightarrow$ `db-integrity-reviewer`.
- Auth, RBAC, Stripe, webhooks, outbox/refund recovery, S3/CloudFront, or secrets/logging changes $\rightarrow$ `security-payments-auditor`.

Resolve all `CRITICAL`/`HIGH` findings (or explicitly record owner-approved exceptions) before closure.

## Step 6 — Documentation & Scope Synchronization

1. Confirm changed APIs, tables, state transitions, env vars, or architecture match `docs/00`–`docs/15`.
2. Verify zero unauthorized architectural drift (no ORMs, no `payment_intents/search`, no `localStorage` tokens, no mock-in-prod, no placeholder/fake UI metrics).
3. Verify no paid AWS resources, production deployments, or live financial calls were executed without explicit owner approval.

## Step 7 — Git Diff & Working-Tree Inspection

1. Run `git diff --check` (zero whitespace/conflict-marker errors).
2. Run `git status --short --branch` and `git diff --stat`.
3. Confirm:
   - Zero `.env` files, keys, tokens, or `client_secret` values staged or committed.
   - All 7 pre-existing untracked Phase 0 ZIP archives remain untouched.
   - Changes are minimal and scoped to the milestone (no unrelated rewrites).

## Step 8 — Evidence-Based Completion Report

Provide a concise final report containing:

1. **Commands Executed & Outcomes:** Exact command lines and pass/fail summaries.
2. **`TC-*` Mapping Table:** Executed vs. unimplemented/deferred scenarios.
3. **Review Findings:** Summary from `db-integrity-reviewer` / `security-payments-auditor` (if invoked) and resolution status.
4. **Documentation Updated:** Files updated or confirmation that no doc drift occurred.
5. **Remaining Risks & Unverified Items:** Explicitly list anything not tested locally (e.g., pending CI, AWS staging, or Stripe live test keys).
6. **Git State:** Branch, status, and whether changes are ready for a focused commit (do not commit/push if the user asked to stop before committing).
