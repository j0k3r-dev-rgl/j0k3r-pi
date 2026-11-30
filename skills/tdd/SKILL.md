---
name: tdd
description: "guide test-driven development (TDD) and regression strategy. Use for behavior changes, bug fixes, reproducing bugs with failing RED tests, risky refactors, RED-GREEN-REFACTOR cycles, and test baseline validation."
license: Apache-2.0
metadata:
  author: j0k3r
  version: "3.5"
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

Use this skill for behavior-changing code work, bug fixes, feature removals, risky refactors, or explicit test work. Load it after the workflow is known.

Do not load it for advice-only conversations or prose-only documentation changes.

## Canonical Scope

This skill owns:

- test strategy for the approved change;
- choice of test-first or regression validation method;
- reuse of existing tests and frameworks; and
- a concise final validation summary, not a TDD audit trail.

It does not own workflow choice, repository-wide reorganization, dependency installation, or commit authority.

## Hard Rules

- Reuse the established test framework and layer from repository evidence.
- Inspect existing tests before creating a new test file.
- Prefer adapting the closest owning test file.
- Keep production code and tests in separate directories (`src/` and `test/`, or the repository's existing separate test root such as `tests/`). Never create new colocated test files inside production source directories (`src/`, `lib/`, `app/`, etc.), unless the language or toolchain strictly requires same-directory test files (for example, Go `*_test.go` package tests) or the user explicitly instructs otherwise. Mirror the source structure under the dedicated test directory when creating new test files; default to `test/` when no separate test root exists yet.
- Do not create duplicate test files, scenarios, fixtures, or helpers.
- Run the narrowest useful baseline before changing existing behavior when the environment allows it.
- Separate pre-existing failures from regressions introduced by the task.
- Ask before changing frameworks, installing dependencies, or migrating colocated tests.
- Prefer the smallest test layer that can prove the required contract without hiding it behind mocks.
- For feature removal, delete obsolete tests and keep only coverage for supported behavior.
- For security or safety-sensitive behavior, include tests for the prohibited outcome.
- Execute TDD for behavior changes: in single-worker mode, observe expected behavior RED before implementing GREEN and refactoring (compilation failures and broken mocks are not behavior RED); in **Dual-Track Parallel TDD** (`UNIT-TESTS` ∥ `UNIT-IMPL`), enforce strict write isolation (test author writes only `test/**`, implementer writes only `src/**`), mandatory edge/runtime obligation coverage, and deterministic post-join execution + oracle audit.
- **Minimum Edge & Runtime Obligation Matrix (Anti-Vague-Tests)**: For every behavioral acceptance criterion, cover applicable obligations beyond the happy path:
  1. **Nominal / Happy Path** per contract.
  2. **Boundaries & Invalid Inputs (BVA)**: `null`/`undefined`, empty strings, whitespace-only and Unicode whitespace (`\u00A0` NBSP, newlines, tabs), zero/negative/extremes, oversized inputs, malformed structured formats, wrong types, invalid enums.
  3. **Exceptional Paths & Runtime Resilience**: controlled error/rejection codes, dependency/repository failures, malformed payloads, repeated/duplicate calls — proving no unhandled runtime crashes or corrupt state.
  4. **Prohibited & Security Outcomes** when applicable (auth/permissions, hostile/injection inputs, forbidden writes).
  5. **Anti-Weak-Oracle Rule**: forbid `skip`/`only`, assertion-free or print-only tests, silent error-swallowing `catch` blocks, and `if/else` branches that always pass.
- **`TEST_DISPUTE` & Anti-Tampering Rule**: In Dual-Track Parallel TDD, the code implementer (`UNIT-IMPL`) is strictly prohibited from modifying test files, fixtures, or runner configs (`workflow_check surface` acts as deterministic tamper gate). If a failing test appears wrong or contradictory to the contract, raise `TEST_DISPUTE` via the Circuit Breaker — never edit the test or special-case around it.
- Follow `AGENTS.md`'s distinction between mandatory TDD execution and compact final reporting: do not save cycle-by-cycle proof or reconstruct an earlier RED. Do not weaken production behavior or tests to manufacture a pass.

## Validation Methods

- **Non-trivial behavior change, risk-bearing bug fix, or business logic/endpoint (Planned Workflow)** → **Dual-Track Parallel TDD** (`UNIT-TESTS` via `02-test-author` ∥ `UNIT-IMPL` via `02-apply` against pinned contract/AC → `workflow_check surface` tamper gate → single deterministic `Integrated Validation` → bounded max 2 remediation rounds if RED, with `tests/**` read-only for `UNIT-IMPL`).
- **Trivial / localized / sequential behavior change or Direct Orchestrator bug fix** → classic single-worker RED → GREEN → REFACTOR.
- **Verification remediation (defects from failed `verify.md`)** → treat each behavioral defect as a bug fix: reproduce it with a failing regression test (RED) before fixing production code (GREEN).
- **Behavior-preserving refactor** → BASELINE → REFACTOR → REGRESSION.
- **Mechanical/generated change** → BASELINE → CHANGE → DIFF/REGRESSION.
- **Documentation/config only** → structural validation.
- **Pure removal with no observable absence contract** → remove obsolete tests, then run relevant regression coverage.
- **Staged / parallel apply (`Preparation` / `Parallel Units` / `Integration`)**:
  - `Preparation` (shared contracts/types/schemas, or minimal interface stubs when brand-new modules/exports must be shared by `UNIT-TESTS` and `UNIT-IMPL`): structural, type, or schema validation (plus contract tests when behavior exists).
  - `Parallel Unit` (module split): execute RED → GREEN → REFACTOR with focused tests inside the unit's own writable and validation scope against pinned Project Contracts or local doubles as needed; do not run repo-wide or shared-resource suites owned by Integration.
  - `Dual-Track Parallel TDD` (`UNIT-TESTS` ∥ `UNIT-IMPL`): in Wave 1, `UNIT-TESTS` (`02-test-author`) authors comprehensive tests strictly under `test/**` without running them against concurrently edited `src/**`, while `UNIT-IMPL` (`02-apply`) implements strictly under `src/**` with isolated build/typecheck only; after `workflow_check surface` confirms zero cross-surface tampering, deterministic `Integrated Validation` runs the real suite once; if RED, run bounded remediation (max 2 rounds: code fixes via `02-apply` with `tests/**` read-only; confirmed contract-violating test fixes via `02-test-author`; ambiguous AC escalated to user via `TEST_DISPUTE`).
  - `Integration`: validate real joined provider/consumer behavior beyond mocks (using RED → GREEN for integration gaps) and run the planned integrated regression command once.

## Decision Gates

Stop and trigger the decision protocol when:

- no usable test framework or environment exists;
- multiple frameworks plausibly own the same layer;
- unrelated failures prevent running even the narrow baseline for the touched area;
- the correct test layer is unavailable;
- existing relevant tests are colocated inside production directories and migrating them to the separate test directory is undecided (never create new colocated tests or silently migrate existing ones);
- the right existing file needs a structural split first; or
- the behavior needed for the current test-first change cannot be reproduced or tested.

These gates concern actual execution and validation, not missing records from earlier TDD cycles.

- **Circuit Breaker**: When any of the test gates above are triggered:
  - **Subagent execution**: stop dependent work and report the exact test failure, missing environment, or irreproducible condition through `ask_orchestrator` when available; wait in the same session. Return `BLOCKED` if no channel or resolution is available. Never skip required tests, fake results, treat an explanation as a passing check, or mark implementation ready without required validation.
  - **Orchestrator execution**: stop immediately, report the test blocker concisely, and ask the user for the missing decision before modifying code.

## Execution Steps

1. Classify the change type.
2. Detect the existing test framework, commands, roots, and candidate owner files.
3. Run the narrowest baseline when needed.
4. Select the owning test file in the separate test directory (`test/` or the repository's existing separate test root) or justify a new one there mirroring source structure; stop if writable scope omits the separate test root.
5. Execute the matching validation method; confirm behavior RED during the work, without recording a TDD chronology.
6. Run focused validation, then relevant broader regression checks.
7. Report only final validation commands/results and unresolved risks in the normal task artifact or response.

## Output Contract

Use the governing task's output format; do not append a separate skill report. Include only a compact final validation summary: commands actually run, outcomes (including failures or skips), and any unresolved risk or blocker. Reference existing reports only when needed to understand an issue. Do not report RED/GREEN chronology, raw logs, inspected-test inventories, or per-cycle evidence.

## References

- `AGENTS.md`
- `skills/workflow-triage/SKILL.md`
