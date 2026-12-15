---
name: subagent-artifact-contracts
description: "define canonical discovery and Planned Workflow Markdown artifacts. Use when delegating to subagents, formatting discovery.md, plan.md, apply.md, or verify.md, defining Execution Scope boundaries, or producing compact READY/BLOCKED handoffs."
license: Apache-2.0
metadata:
  author: j0k3r
  version: "4.0"
registry:
  category: "workflow"
  domains: "subagents, markdown-artifacts, openspec, handoff-contracts, execution-scope"
  paths: "subagents/**/*.md, openspec/changes/**/*.md, skills/subagent-artifact-contracts/SKILL.md, skills/work-workflow/SKILL.md, AGENTS.md"
  keywords: "subagent artifact contract, compact handoff, handoff format, discovery.md, artifact path, next action, workflow status, execution scope, planned-workflow, apply.md, verify.md, workflow archive summary, memory_archive"
  phases: "apply, verify, archive"
  related: "work-workflow, skill-authoring"
  priority: 94
---

# Subagent Artifact Contracts

## Activation Contract

Use before producing or validating a governed Markdown artifact/handoff, or when editing definitions that consume these contracts.

## Canonical Scope

Own artifact structure, status, `Execution Scope`, evidence formatting, and compact handoffs. Routing/authorization live in `AGENTS.md`; lifecycle/gates live in `work-workflow`; staged/parallel/Dual-Track apply rules live in `work-workflow/references/parallel-apply.md`.

## Hard Rules

- Use English for workflow artifacts and all handoffs; research reports follow their assigned language.
- `READY` requires concrete paths, IDs, evidence, and commands—zero placeholders or invented authority. Artifact status and handoff status must agree.
- **Circuit Breaker**: Unresolved decisions, scope ambiguities, or missing material evidence stop dependent work immediately (`ask_orchestrator` if available, else `BLOCKED`). Failed/unexecuted required checks remain blockers.
- Each artifact-producing worker writes only its assigned artifact (`02-apply` and `02-test-author` also edit only their authorized writable paths). Archive is orchestrator-only.
- `Configuration Lock` and Git authorization still apply inside `Writable Paths`.
- Delegated artifact-producing workers return **only** the 4-field Handoff block (no repeated evidence, file inventories, or skill-use headers).

## Shared Blocks

### Workflow Status

Every governed workflow artifact starts at line 1 with:

```markdown
## Workflow Status
- Status: READY | BLOCKED
- Blockers: None | <specific blocker>
```

`READY` requires `Blockers: None`.

### Execution Scope

Included in `plan.md`:

```markdown
## Execution Scope
- Root: /absolute/workspace/root
- Allowed Paths:
  - /absolute/workspace/root/module/**
- Writable Paths:
  - /absolute/workspace/root/module/**
- Allowed Bash:
  - exact authorized command
- Notes: plain text boundary
```

- Exact labels; plain-text values (no code spans, quotes, or placeholders). `Root` is absolute.
- Express scope as narrowest common parent directory roots (`/**`), not upfront file inventories or redundant child lists. Explicit tighter user file restrictions prevail over parent consolidation.
- Include the separate test root (`test/**` / `tests/**`) in `Writable Paths` whenever a narrow module parent does not already cover it. `Allowed Paths` covers read access (writable roots + minimal read-only roots); exact inputs cited by authorized artifacts/skills are task-bound read-only inputs.
- `Allowed Bash` lists exact authorized commands and/or a bounded read-only validation allowance (task-relevant stat/hash + read-only Git identity) and, for code/test work, a bounded focused test-runner invocation over authorized test roots, or the sole item `None`. Excludes injection, untrusted interpolation, destructive commands, credential/env inspection, network writes, and silent traversal.
- `Notes` state exclusions/constraints. This is an authorization contract, not OS sandboxing.

### Handoff

Every governed delegated result returns **only**:

```markdown
## Handoff
- Status: READY | BLOCKED | FAILED
- Artifact: <exact artifact path or None>
- Blockers: None | <one concise blocker or failure>
- Next action: <one permitted action or None>
```

No trailing prose. If output path authority is missing, return `BLOCKED` with `Artifact: None`.

### Workflow Archive Summary

Archive traceability is orchestrator-authored through the always-active `memory_archive` (`save|search|get|list|reindex`) tool, which persists complete workflow Markdown plus a dedicated embedding `summary` in isolated `workflow_*` tables (`workflow_type` `planned` | `direct`) with zero `memory_search` pollution.

- **`summary` contract** (required in both modes): concise, explicit English optimized for a 384-d E5 embedding (because `memory_archive` embeds ONLY `summary`). Structure every summary to cover:
  - `Modules:` affected services/packages/directories;
  - `Added:` new features, endpoints, modals, packages, or fields;
  - `Changed:` modified behavior, business rules, contracts, or refactors;
  - `Removed:` explicitly removed features, endpoints, flags, or behaviors **and why** (critical so future agents do not re-introduce intentionally removed behavior);
  - `Key identifiers:` concrete entities, routes, tables, packages, or `MINI-###` deliverables (preserve exact technical literals); and
  - `Verification & commit:` final validation outcome and verified Git `commit` SHA.
  Exclude raw secrets, full verbatim Markdown dumps, and raw logs.
- **Planned Workflow (2 steps)**: step 1 `memory_archive({ action: "save", change_dir, summary, commit, started_at? })` auto-derives `slug` and `started_at` and stores `workflow_type: "planned"`; require `committed: true` and a positive integer `archive_id`. Step 2 `workflow_record({ change_dir, action: "archive", author, reference, commit, archive_id })` deletes `openspec/changes/<slug>` only after its gates pass (delete-on-archived).
- **Direct Orchestrator (single step)**: `memory_archive({ action: "save", markdown_content, slug, commit, summary, started_at? })` stores `workflow_type: "direct"` with a synthetic `direct.md` manifest and `started_at` defaults to `finished_at`; no `workflow_record archive`, `flow.json`, or change directory applies.
- Both modes require non-empty `summary` and a valid Git `commit`; preserve historical `openspec/archive/` directories without automatic migration.

## Evidence-First File Access

Confirm inferred paths before reading; resolve unexpected symlinks before following; treat `ENOENT` as `NOT_FOUND` (never guess filename variants). Distinguish observed facts from inference using concrete file/line, symbol, command, or source references. Never store raw secrets in artifacts.

## Artifact Templates

### `discovery.md`

Assigned exact path `openspec/changes/<change-slug>/discovery.md` (or `discovery-<topic>.md` with disjoint `EVID-###` ranges in parallel fan-out). Sections after `Workflow Status`:
1. `Question & Scope` (question, consolidated roots, exclusions, revision/date)
2. `Findings` (`### EVID-001: <finding>` with `Source`, `Fact`, `Relevance`, `Confidence: HIGH | MEDIUM | LOW`)
3. `Unknowns & Limits`
4. `Recommended Next Action` (recommendation, not consent)

`READY` means investigation complete, not apply authorization.

### `plan.md`

Sections after `Workflow Status`:
1. `Goal`
2. `Scope & Exclusions`
3. `Execution Scope`
4. `MINI-###` items (`Contract`, `Acceptance`, `Canonical sources`, `Validation`, `Depends on` — non-empty values on the same line as each label; indented details may follow)
5. Optional `Project Contracts`, `Apply Sequence`, `Parallel Units`, `Integrated Validation` (follow `../work-workflow/references/parallel-apply.md` for syntax, Dual-Track shared-MINI pairs, disjoint `Writable:` surfaces, and contract pinning)
6. `Risks & Constraints` (including parallelism assessment and inherited user choices)
7. `Open Decisions` (strictly `None` when resolved; record approved choices inside MINI items)
8. `Next Permitted Action`

Use this minimal canonical shape (replace all example values before `READY`):

```markdown
## Workflow Status
- Status: READY
- Blockers: None

## Goal
Return one from the source module.

## Scope & Exclusions
Source module only; no dependency or configuration changes.

## Execution Scope
- Root: /absolute/workspace/root
- Allowed Paths:
  - /absolute/workspace/root/src/**
- Writable Paths:
  - /absolute/workspace/root/src/**
- Allowed Bash:
  - node --check src/code.js
- Notes: No Git mutations or unrelated changes.

## MINI-001: Source module result
- Contract: The source module returns one.
- Acceptance: Calling the module returns the numeric value one.
- Canonical sources: Approved user request to return one.
- Validation: Apply runs node --check src/code.js; verify checks the return value independently.
- Depends on: None

## Risks & Constraints
Syntax validation does not prove the return value; independent behavioral verification is required.

## Open Decisions
None

## Next Permitted Action
The orchestrator checks the plan and confirms applicable implementation consent before apply.
```

For new Planned changes, `01-planning` runs `workflow_check({ change_dir, phase: "plan" })` and fixes structural defects until `PASS` before `READY`. Cite `discovery.md` `EVID-###` IDs directly; define tests/regression checks, not TDD histories.

### `apply.md`

Sections after `Workflow Status`:
1. `Workflow & Authorization` (slug, authority plan, user consent author + message reference, `plan_sha256` receipt ref, real runtime task/session ID)
2. `Implementation Summary` (concise outcome, covered `MINI-###` IDs, actual created/modified/deleted files listed once)
3. `Final Validation` (commands run, aggregate outcomes incl. failures/skips, checks still pending with owner)
4. `Deviations & Residual Risks` (`None` when absent)
5. `Candidate Identity` (base revision and candidate identity)
6. `Next Permitted Action`

Keep compact (no TDD histories, raw logs, or per-scenario proof matrices). Staged/parallel workers write `apply-preparation.md`, `apply-<UNIT-ID>.md`, or `apply-integration.md` (no monolithic `apply.md` needed). In Dual-Track Wave 2 remediation, append remediation outcomes and preserve **all** Wave 1 + Wave 2 runtime session IDs.

### `verify.md`

Sections after `Workflow Status`:
1. `Verification Result` (`Verification Result: PASS` required for `READY`)
2. `Contracts & Candidate Reviewed` (plan/candidate/contract identities + reviewer runtime session ID vs every implementing session ID)
3. `Evidence Matrix` (one row per `MINI-###`: acceptance checks, fresh evidence, `PASS` or issue — single home for acceptance proof)
4. `Acceptance Coverage` (gaps/exceptions only; else reference matrix)
5. `Implementation & Final Validation Review` (discrepancies only)
6. `Issues & Required User Decision`
7. `Applicable Code & Scope Compliance`
8. `Post-Verification Continuity Snapshot`

For new Planned changes, compute the continuity snapshot via read-only `workflow_check({ change_dir, phase: "snapshot" })` (paginating `diagnostic_offset` on `next_offset`). After writing `verify.md`—and after any subsequent edit to `verify.md`—`03-verify` must run `workflow_check({ change_dir, phase: "verify" })`, fix any structural defects in-place, and recheck until `PASS` with `verify_artifact_checked: true` (`verify.md validated`) before returning `READY`. For historical exemptions without `workflow_check`, use sorted `[absolutePath, state, hash]` (`present` + lowercase SHA-256, or `absent` + `""`), UTF-16 `a < b` sort, and `sha256(JSON.stringify(sortedRecords))` with the exact reproducible read-only command. Any `DRIFT`, duplicate path, or unexpected symlink blocks `READY`.

## Structured Receipt Boundary

`workflow_record` (`authorize|baseline|candidate|verify|archive`) is orchestrator-only and maintains `flow.json`; its `archive` action deletes `openspec/changes/<slug>` only after the `deliver`, `snapshot` continuity, verified Git `commit`, and positive integer `archive_id` gates pass. `memory_archive` (`save|search|get|list|reindex`) is the always-active `pi-persistent-memory` traceability tool that persists the change Markdown plus the archive `summary` for both `workflow_type` values before any deletion. `workflow_check` (`plan|apply|verify|deliver|snapshot|surface`) is read-only for orchestrator and authorized workers. Receipts complement Markdown contracts—never invent session IDs or migrate historical changes solely to add `flow.json`.

## References

- `~/.pi/agent/AGENTS.md`
- `~/.pi/agent/skills/work-workflow/SKILL.md`
- `~/.pi/agent/skills/work-workflow/references/parallel-apply.md`
- `~/.pi/agent/subagents/`
