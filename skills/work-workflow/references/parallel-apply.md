# Contract-first parallel implementation

Use within Planned Workflow apply, not as another lifecycle or phase. User decisions and the Direct Orchestrator override remain authoritative. Existing plans keep their recorded contract; never retrofit active/historical changes automatically.

## Choose the split from project context

During planning, explicitly assess useful parallel work. Record the chosen split or the concrete reason for sequential execution in Risks & Constraints. Honor user choices about parallelism, file organization and architecture; transmit those decisions to every affected worker. Never assume a backend/frontend split, repository count, framework or worker count.

Separate information dependencies (a consumer needs an agreed interface) from implementation dependencies (a check needs a working provider). An agreed contract can unblock independent implementation before the provider exists. Do not remove real dependencies just to pass the checker.

Use actual project boundaries: HTTP APIs, local interfaces, server functions/actions, loader/action data, IPC commands/events, libraries, **or Dual-Track Parallel TDD (`UNIT-TESTS` ∥ `UNIT-IMPL`)** when separating test authoring (`test/**`) from production implementation (`src/**`) prevents test tampering and vague happy-path tests. Next.js/React Router server code and UI may run in parallel when separate files and framework boundaries permit it; a shared route file has one writer. Go, Rust, Java, desktop and other stacks follow the same ownership rules. Do not introduce HTTP, restructure the application, add dependencies or split files merely to manufacture concurrency. A material organizational choice not already resolved by user instructions or repository conventions goes to the user through the orchestrator.

## Dual-Track Parallel TDD (`UNIT-TESTS` ∥ `UNIT-IMPL`)

For non-trivial behavioral changes, risk-bearing bug fixes, or business logic/endpoints where production code and tests live in separate roots (`src/**` vs `test/**` or `tests/**`), planning should prefer splitting test authoring from implementation using the existing `Parallel Units` mechanism (no new phase or extension):

- **When `Preparation` is needed vs skipped**:
  - Modifying existing modules/endpoints/signatures → skip `Preparation`; both units start immediately in parallel against the existing signatures and `plan.md`.
  - Introducing brand-new modules, exported functions/classes, or shared types → include a minimal `Preparation` MINI that creates only the pinned signature/type stubs listed in `Project Contracts` before fan-out so `UNIT-TESTS` and `UNIT-IMPL` never diverge on paths or symbols.
- **Wave 1 (Concurrent Launch — Information Barrier)**:
  - `UNIT-TESTS` (delegated to `02-test-author`): `Writable:` ONLY the separate test root(s) (`test/**` / `tests/**`); writes full coverage (happy path + boundaries/invalid inputs + runtime exception resilience + security/prohibited outcomes per `skills/tdd/SKILL.md`) strictly from `plan.md` + `Project Contracts`, without seeing in-flight edits from `UNIT-IMPL` and without running the suite against live-edited `src/**` (avoids race conditions; performs syntax/oracle self-check only). Writes `apply-UNIT-TESTS.md`.
  - `UNIT-IMPL` (delegated to `02-apply` in code-only mode): `Writable:` ONLY production root(s) (`src/**`); **strictly prohibited** from touching tests, fixtures, or runner configs. Implements cleanly from `plan.md` + `Project Contracts` (blind to `UNIT-TESTS`) and runs isolated build/typecheck only. Writes `apply-UNIT-IMPL.md`.
- **Deterministic Fan-In (Tamper Gate + Single Execution)**:
  1. Orchestrator runs `workflow_check({ change_dir, phase: "surface" })` — automatically rejects any cross-surface edit (e.g. `UNIT-IMPL` touching `tests/**` or `UNIT-TESTS` touching `src/**`) or `Project Contracts` drift.
  2. Orchestrator (or declared `Integration` worker) runs `Integrated Validation` once against the joined code + tests.
  3. **If PASS** → proceed directly to candidate capture and independent `03-verify` (1 parallel wave total, zero ping-pong).
- **Wave 2 — Bounded Remediation (ONLY if `Integrated Validation` fails; max 2 rounds)**:
  - Before launching Wave 2, optionally capture a labeled baseline (e.g. `wave-2-round-1`) in `flow.json` so remediation deltas remain attributable.
  - Orchestrator triages failures against `plan.md`:
    - **Code defects** → relaunch `02-apply` (`Writable:` `src/**` only, `tests/**` strictly **READ-ONLY**, now permitted to run the test command to iterate code to GREEN). The existing explicit apply authorization covers Wave 2 remediation within unchanged scope when the prompt cites the failed `Integrated Validation` command/output and current `plan.md`.
    - **Confirmed test defect contradicting `plan.md`** → relaunch `02-test-author` (`Writable:` `tests/**` only) with the exact surgical fix; if both code and test have disjoint confirmed defects, both may run in parallel in Wave 2.
    - **Ambiguous AC or `TEST_DISPUTE` raised by `02-apply`** → pause affected work and ask the user; never let `02-apply` edit tests or weaken assertions.
  - Preserve **every** Wave 1 and Wave 2 runtime task/session identity inside `apply-UNIT-IMPL.md` / `apply-UNIT-TESTS.md` (append remediation outcomes instead of erasing Wave 1 executor provenance) and pass all unique Wave 1 + Wave 2 executor IDs in `workflow_record action="candidate"`.
  - Recheck `workflow_check({ change_dir, phase: "surface" })` (against the pre-Wave-1 baseline for the full candidate deliverable list, plus any Wave 2 baseline for remediation attribution) and rerun `Integrated Validation`. If still failing after **2 remediation rounds**, trip the Circuit Breaker and report the unresolved failures to the user.
- **Simple / trivial / mechanical / doc-only changes**: keep classic single-worker `02-apply` (do not force a dual-track split where overhead exceeds value).

Plan disjoint concurrent write surfaces, necessary read access and isolated validation resources. Prefer directory roots; use multiple roots or exact files when existing sibling modules share a directory. Exact-file ownership is a concurrency boundary, not a requirement to predict every implementation file. Shared schemas, generated outputs, lockfiles, barrels and test setup have one owner; finish required shared writes before fan-out. Independent checks must not compete over ports, databases, fixtures or caches.

## Keep contracts in the project

Reuse the canonical contract and documentation convention already present. For a changed cross-unit interface, maintain concise project documentation outside openspec/workflow artifacts, divided by resource/capability with a small index when useful. Reference existing types/schemas instead of copying them into Markdown. HTTP may use an existing OpenAPI layout; server functions, actions and desktop IPC may use types/schemas plus focused behavioral documentation. Do not require OpenAPI, an ADR, a new skill, generators, dependencies or a documentation tree for every change.

Document only the necessary agreed inputs/results, errors, authorization/trust boundaries, serialization and relevant limits. Examples/fixtures must match that contract. List exact canonical files and all relevant modular fragments under Project Contracts; no recursive reference discovery is performed. A MINI owns authorized contract creation/update; 01-planning still writes only plan.md. Missing contract files are permitted at planning/apply authorization but must exist before consumers start and candidate capture.

Before fan-out, the orchestrator reads preparation evidence, validates the contract with the project's available checks, and records exact file SHA-256 identities in the existing preparation summary (or existing apply evidence for a reused contract). Pass the same references/identities to all consumers. Treat contracts as read-only during parallel execution. The orchestrator rechecks identities at fan-in. Discrepancies pause affected work: resolve the decision, update the canonical source through its assigned owner, review plan/consent continuity if affected, and revalidate affected consumers before resuming. Never let one worker silently change another's agreement.

New/changed contract files are candidate deliverables. Unchanged read-only contract inputs are additionally hashed by the checker in flow.json so later drift blocks verification/delivery; include them in the verifier's continuity snapshot as reviewed inputs as well. This does not parse contract semantics or replace conformance tests.

## Optional staged apply syntax

Simple independent changes retain Parallel Units alone. When actual preparation or integration implementation is needed, add Apply Sequence. It requires at least two units; each MINI belongs once to Preparation, one unit, or Integration, **except in Dual-Track Parallel TDD**, where behavioral MINIs may be shared exclusively between a matching test/implementation pair (`UNIT-TESTS` and `UNIT-IMPL`, or matching suffixed pairs `UNIT-TESTS-<SUFFIX>` and `UNIT-IMPL-<SUFFIX>`) with strictly disjoint `Writable:` roots. Use None for an absent stage. This is a bounded three-part sequence, not a general task scheduler.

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

Paths/commands here are examples, never executable authority. Separate multiple unit surfaces with exactly ` ; `. Unit surfaces may be directory roots ending in /** or exact files, inside Execution Scope Writable Paths. Concurrent surfaces may not overlap, including exact files under another unit's directory. Preparation depends only on preparation; a unit may depend on preparation and itself, never another unit or integration; integration may depend on all earlier work or itself, subject to acyclic MINI dependencies.

Integrated Validation names the owner and concrete command permitted by Allowed Bash. It is required with Apply Sequence and Dual-Track Parallel TDD; new plans with parallel units alone also specify it. Without integration implementation, the orchestrator runs the integrated command after fan-in. A sequential plan needs no empty sequence, unit or contract sections.

## Execute and join

1. Reuse applicable consent and capture the Surface Check baseline. If Preparation has items, delegate one 02-apply with only those items, its approved stage surface and apply-preparation.md. No unit starts before required preparation/checks pass.
2. Launch every independent unit concurrently in the same parent turn, one worker each (`02-test-author` for `UNIT-TESTS` / dedicated test-authoring units; `02-apply` for implementation units), respecting tool-selected mode and runtime capacity. Give each worker its MINI set, exclusive write surfaces, necessary read-only contract inputs, inherited user decisions, contract identities and `apply-<UNIT-ID>.md`. Do not give unit workers the whole writable scope as a fallback.
3. Read every result and perform baseline-relative attribution and contract-identity checks. A missing decision pauses its dependent work and phase advancement. Independent already-authorized units may continue only with unchanged contracts, disjoint surfaces and isolated resources. Never present a partial result as the complete candidate.
4. If Integration has items, delegate one 02-apply in a separate implementation session, after all prerequisite units have joined, with only integration items and explicitly bounded surfaces. It writes apply-integration.md and owns the integrated command. Its writes may touch prior unit surfaces only after those writers have settled. Otherwise the orchestrator owns the integrated command. Do not duplicate the run just to produce another report. Correct incompatibilities through assigned surfaces and applicable consent; verification is not an implementation worker.
5. Capture one complete candidate after all required checks pass. Supply every deliverable/deletion and every actual preparation/unit/integration implementation session. Each declared stage/unit needs its own READY apply summary and executor; later authorized remediation executors are also included. No monolithic apply.md or new phase artifact is required. One independent 03-verify reviews the complete MINI set, current canonical contracts, all apply summaries and integrated behavior, not merely mock-based unit tests.

## Questions without losing safe progress

Workers use ask_orchestrator when runtime provides it and wait in the same session; they do not guess, self-authorize or return terminal BLOCKED just to ask a live question. The parent checks supplied decisions and exact project evidence first, asks the user for any unresolved material choice, then relays the answer through subagent_run action: message. Product, architecture, scope and risk decisions remain user-owned. Messages carry context/answers, not implicit approval to expand authority.

Without a live question channel, return BLOCKED with the exact missing decision. Do not force background mode or relaunch a blocked/cancelled/failed task merely to keep the flow moving. Preserve usable independent work; apply existing continuation/retry consent limits. No sibling messaging tool or runtime behavior change is introduced here.
