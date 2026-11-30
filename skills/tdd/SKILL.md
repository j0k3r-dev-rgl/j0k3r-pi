---
name: tdd
description: "guide test-driven development (TDD) and regression strategy. Use for behavior changes, bug fixes, reproducing bugs with failing RED tests, risky refactors, RED-GREEN-REFACTOR cycles, and test baseline validation."
license: Apache-2.0
metadata:
  author: j0k3r
  version: "3.6"
registry:
  category: "quality"
  domains: "tdd, testing, regression-testing"
  paths: "src/**, lib/**, app/**, packages/*/src/**, tests/**, test/**, spec/**, **/__tests__/**, **/*.test.*, **/*.spec.*"
  keywords: "tdd, red green refactor, regression test, failing test, characterization test, test layer, bug fix test, feature removal test"
  phases: "apply"
  related: "workflow-triage"
  priority: 90
---

# TDD

## Activation Contract

Use for behavior-changing code work, bug fixes, feature removals, risky refactors, or explicit test work after the workflow is known. Do not load for advice-only or prose-only changes.

## Canonical Scope

Own test strategy, validation method selection, test-directory separation, edge/runtime obligation design, anti-weak-oracle rules, and concise final validation reporting. Does not own workflow routing, dependency installation, or commit authority.

## Hard Rules

- Reuse the repository's established test framework, layer, helpers, and closest owning test file; avoid duplicate test files or fixtures.
- **Separate test root**: Keep production code and tests in separate directories (`src/` vs `test/`, or the repo's existing separate test root such as `tests/`). Never create new colocated test files inside production directories unless the language/toolchain strictly requires it (e.g. Go `*_test.go`) or the user explicitly instructed otherwise. Mirror source structure under `test/` when no separate root exists yet.
- Run the narrowest useful baseline before changing existing behavior; separate pre-existing failures from task regressions.
- Prefer the smallest test layer that proves the contract without hiding behavior behind mocks. For feature removal, delete obsolete tests and validate retained behavior.
- Ask before changing frameworks, installing dependencies, or migrating colocated tests.
- **Minimum Edge & Runtime Obligation Matrix (Anti-Vague-Tests)**: Cover all applicable categories beyond the happy path for every behavioral acceptance criterion:
  1. **Nominal / Happy Path**: exact outputs, status codes, persisted/returned structure, side effects per contract.
  2. **Boundaries & Invalid Inputs (BVA)**: `null`/`undefined`, empty strings, whitespace-only and Unicode whitespace (`\u00A0`, tabs, newlines), zero/negative/extremes, oversized payloads, malformed formats/types/enums.
  3. **Exceptional Paths & Runtime Resilience**: controlled error/rejection codes, dependency/repository failures, malformed payloads, duplicate/repeated calls—proving clean handling and no unhandled runtime crashes or corrupt state.
  4. **Prohibited & Security Outcomes** (when applicable): auth/permission boundaries, hostile/injection inputs, forbidden writes.
- **Anti-Weak-Oracle Rules**: Strictly forbid `skip`/`only` (`test.skip`, `it.only`, `@Disabled`, commented-out tests), assertion-free/print-only tests, silent error-swallowing `catch` blocks, `if/else` branches that always pass, and mocks mirroring unverified internals instead of the public contract.
- **Anti-Tampering (`TEST_DISPUTE`)**: Never weaken production behavior or tests to force green. In Dual-Track Parallel TDD, `UNIT-IMPL` must never edit test files/configs and must escalate contract/test mismatches as `TEST_DISPUTE` (see `work-workflow/references/parallel-apply.md`).
- **Execution vs. Reporting (`AGENTS.md`)**: Execute TDD cleanly during work, but never save RED/GREEN cycle histories or reconstruct past RED runs.

## Validation Methods

- **Non-trivial behavior change, risk-bearing bug fix, or business logic/endpoint (Planned Workflow)** → **Dual-Track Parallel TDD** (`02-test-author` ∥ `02-apply`, surface tamper gate, post-join `Integrated Validation`, bounded Wave 2 remediation per `work-workflow/references/parallel-apply.md`).
- **Trivial/localized/sequential behavior change, Direct Orchestrator bug fix, or verify remediation** → classic single-worker **RED → GREEN → REFACTOR** (RED must fail on expected behavior, not compile/setup/mock errors).
- **Behavior-preserving refactor** → **BASELINE → REFACTOR → REGRESSION**.
- **Mechanical/generated change** → **BASELINE → CHANGE → DIFF/REGRESSION**.
- **Documentation/config only** → structural validation.
- **Pure removal (no observable absence contract)** → remove obsolete tests + run regression suite.
- **Staged / Module Parallel Units**: `Preparation` uses structural/type/contract checks; module `Parallel Units` run focused unit RED → GREEN → REFACTOR against pinned `Project Contracts`; `Integration` proves real joined provider/consumer behavior beyond mocks and runs the integrated suite once.

## Decision Gates & Circuit Breaker

Stop and escalate (`ask_orchestrator` or `BLOCKED` in subagents; ask user in orchestrator) when: no usable test framework/env exists, multiple frameworks conflict for the same layer, unrelated failures block even the narrow baseline, writable scope omits the separate test root, existing colocated tests raise an undecided migration choice, or the behavior cannot be reproduced/tested. Never skip required tests or fake results.

## Execution Steps

1. Classify change type and detect existing test framework, roots, and owning test files.
2. Run narrowest baseline when needed.
3. Select/create owning test file in the separate test root (or follow Dual-Track ownership).
4. Execute matching validation method with full edge/runtime obligations and strong assertions.
5. Run focused checks, then broader regression checks.
6. Report only final commands/outcomes and unresolved risks in the normal task artifact/response (no separate skill header or TDD chronology).

## References

- `AGENTS.md`
- `skills/work-workflow/references/parallel-apply.md`
- `skills/workflow-triage/SKILL.md`
