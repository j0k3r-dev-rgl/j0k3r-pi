# Contract-First Parallel Implementation & Dual-Track Parallel TDD

Use within Planned Workflow apply, not as another lifecycle or phase. User decisions and the Direct Orchestrator override remain authoritative; never retrofit existing plans automatically.

## Choose the split from project context

During planning, assess useful parallel work from actual project structure and inherited user decisions; record the split or concrete sequential impediment in `Risks & Constraints`. Never assume a fixed backend/frontend split, stack, or worker count, and never refactor solely to manufacture concurrency.

Separate information dependencies (agreed interface) from implementation dependencies (working provider). Valid parallel boundaries include HTTP APIs, server functions/actions, IPC, libraries, **or Dual-Track Parallel TDD (`UNIT-TESTS` ∥ `UNIT-IMPL`)**. Shared files, schemas, barrels, lockfiles, and test setup have one writer (complete shared writes in `Preparation` before fan-out). Concurrent checks must not compete over shared ports, databases, fixtures, or caches.

## Dual-Track Parallel TDD (`UNIT-TESTS` ∥ `UNIT-IMPL`)

For non-trivial behavioral changes, risk-bearing bug fixes, or business logic/endpoints with separate test roots (`src/**` vs `test/**` or `tests/**`), prefer splitting test authoring from production implementation using `Parallel Units`:

- **MINI ownership**: `workflow_check` allows shared behavioral `MINI-###` exclusively between a matching pair (`UNIT-TESTS` and `UNIT-IMPL`, or matching suffixed pairs `UNIT-TESTS-<SUFFIX>` and `UNIT-IMPL-<SUFFIX>`) with strictly disjoint `Writable:` roots and mandatory `Integrated Validation`. All other unit pairs remain strictly single-owner per MINI.
- **`Preparation` (when needed)**: Skip when modifying existing modules/signatures. Include minimal `Preparation` only when brand-new exported modules/types/stubs must be pinned in `Project Contracts` before fan-out.
- **Wave 1 (Concurrent Launch — Information Barrier)**:
  - `UNIT-TESTS` (`02-test-author`): `Writable:` ONLY test root(s). Writes comprehensive tests (Nominal, BVA/Invalid Inputs, Exceptional/Runtime Resilience, Prohibited/Security per `skills/tdd/SKILL.md`) strictly from `plan.md` + pinned `Project Contracts`, blind to `UNIT-IMPL` in-flight edits. Does **not** run the full test suite during Wave 1 (avoids live race); performs syntax/type/oracle self-audit only and writes `apply-UNIT-TESTS.md`.
  - `UNIT-IMPL` (`02-apply` code-only): `Writable:` ONLY production root(s); **strictly prohibited** from creating/editing/formatting any test file, fixture, or runner config. Implements cleanly blind to `UNIT-TESTS`, runs isolated build/typecheck only, and writes `apply-UNIT-IMPL.md`.
- **Deterministic Fan-In (Tamper Gate + Single Execution)**:
  1. Orchestrator runs `workflow_check({ change_dir, phase: "surface" })`—rejects any cross-surface edit or `Project Contracts` drift.
  2. Orchestrator (or declared `Integration` worker) runs `Integrated Validation` once on the joined code + tests.
  3. **If PASS** → proceed directly to `workflow_record action="candidate"` and independent `03-verify`.
- **Wave 2 — Bounded Remediation (ONLY on `Integrated Validation` failure; max 2 rounds)**:
  - Optionally capture a labeled baseline (e.g. `wave-2-round-1`) in `flow.json` before relaunching so remediation deltas remain attributable.
  - Orchestrator triages failures against `plan.md`:
    - **Code defects** → relaunch `02-apply` (`Writable:` `src/**` only, `tests/**` strictly **READ-ONLY**, now permitted to run the test command to iterate code to GREEN). Prior explicit apply consent remains valid within unchanged scope when prompt cites the failed `Integrated Validation` result and current `plan.md`.
    - **Confirmed test defect contradicting `plan.md`** → relaunch `02-test-author` (`Writable:` `tests/**` only) with exact surgical fix (may run concurrently with `02-apply` if defects are disjoint).
    - **Ambiguous AC or `TEST_DISPUTE`** → pause affected work and ask the user; never let `02-apply` edit tests or weaken assertions.
  - Append remediation outcomes in `apply-UNIT-*.md` preserving **every** Wave 1 and Wave 2 runtime session ID, and pass all unique executor IDs to `workflow_record action="candidate"`.
  - Recheck `surface` (against pre-Wave-1 baseline for complete `candidate_files`) and rerun `Integrated Validation`. After **2 failed rounds**, trip the Circuit Breaker and report unresolved failures to the user.
- **Simple / trivial / mechanical / doc-only changes**: Keep classic single-worker `02-apply`.

## Project Contracts

Keep cross-unit interface contracts in project-resident files outside `openspec/`, reusing existing types/schemas and modular docs without imposing OpenAPI/ADRs/generators. List exact canonical files (and relevant modular fragments) under `## Project Contracts` in `plan.md` (no recursive discovery). An authorized apply MINI creates/updates them (`01-planning` writes only `plan.md`).

Before fan-out, the orchestrator validates contracts and records exact SHA-256 identities in `apply-preparation.md` (or existing apply evidence), passes those identities to all consumers, treats them as read-only during unit execution, and rechecks at fan-in. `workflow_record action="candidate"` hashes both changed deliverables and unchanged read-only contracts so later drift blocks verification/delivery.

## Staged & Parallel Syntax

`Apply Sequence` is optional (required only when Preparation or Integration MINI items exist) and requires at least two `Parallel Units`. Every MINI belongs once to Preparation, one unit, or Integration (except Dual-Track pairs above). Preparation depends only on Preparation; units depend only on Preparation/themselves (or their Dual-Track pair); Integration joins earlier work.

```text
## Apply Sequence
- Preparation: MINI-001
- Integration: MINI-004

## Parallel Units
- UNIT-SERVER: MINI-002 | Writable: /workspace/app/actions.ts ; /workspace/tests/server/**
- UNIT-UI: MINI-003 | Writable: /workspace/app/components/**

## Integrated Validation
- Owner: Integration worker
- Command: cd /workspace && npm test

## Project Contracts
- /workspace/docs/contracts/messages.md
- /workspace/app/contracts/messages.ts
```

Separate multiple unit surfaces with ` ; `. Surfaces may be directory roots (`/**`) or exact files inside `Writable Paths`, and must be strictly disjoint. `Integrated Validation` (`Owner` and `Command` allowed by `Allowed Bash`) is required for both `Apply Sequence` and Dual-Track Parallel TDD. Sequential plans omit all four sections.

## Execute, Join & Live Questions

1. Confirm consent and capture pre-apply `baseline`. Run `Preparation` (if declared) to `READY` and pin contract SHA-256s before fan-out.
2. Launch all independent units concurrently in one parent turn (`02-test-author` for `UNIT-TESTS*`, `02-apply` for implementation units), omitting `mode` unless explicitly requested. Pass each worker its MINI subset, exclusive `Writable:`, read-only contract identities, inherited user decisions, and `apply-<UNIT-ID>.md`.
3. Collect results, run `surface` attribution and contract-identity checks. If `Integration` has items, delegate one `02-apply` after prerequisite units settle (`apply-integration.md`, owns integrated command); otherwise the orchestrator runs `Integrated Validation` once.
4. Capture one complete candidate with all deliverables/deletions, all declared READY apply summaries, and every implementing session ID (including Preparation, units, Integration, and Wave 2). Delegate one independent `03-verify` over the complete candidate and MINI set.
5. **Live questions**: Workers ask via `ask_orchestrator` when available and wait (otherwise `BLOCKED`). Parent relays known facts/approved decisions via `subagent_run action: message` and asks the user for unmade decisions; messages never expand authority. Only dependent work pauses; never force background mode or cancel unrelated healthy siblings.
