---
name: work-workflow
description: "Run authorized Planned Workflow lifecycle with lightweight contracts. Trigger: multi-step implementation, complex changes, or bounded delegation across workers and verifiers."
license: Apache-2.0
metadata:
  author: j0k3r
  version: "17.2"
registry:
  category: "workflow"
  domains: "openspec, planned-workflow, artifact-lifecycle"
  paths: "openspec/changes/**/*.md, openspec/archive/**/*.md, subagents/0*.md, skills/work-workflow/SKILL.md"
  keywords: "planned-workflow, openspec change, discovery.md, plan.md, apply.md, verify.md, archive workflow"
  phases: "apply, verify, archive"
  related: "workflow-triage, tdd"
  priority: 92
---

# Planned Workflow

## Activation Contract

Use after Planned Workflow selection or to inspect an existing lightweight change. Explicit no-delegation authorization selects Direct Orchestrator instead; never reintroduce delegated phases under that override.

## Canonical Scope

Own the lightweight lifecycle, phase gates, Surface Check, independent verification, and archive. `AGENTS.md` owns authorization/scope; `subagent-artifact-contracts` owns artifact/handoff formats; `references/parallel-apply.md` owns staged/parallel apply and Dual-Track Parallel TDD.

## Hard Rules

- Keep one coherent contract under `openspec/changes/<change-slug>/`: optional `discovery.md` (or `discovery-<topic>.md`), `plan.md`, `apply.md` (or staged/unit apply summaries), `verify.md`, plus `flow.json` for new Planned changes. Resolve material product questions in `plan.md`; never create a separate PRD phase.
- Reuse prior research under `AGENTS.md` and `workflow-triage`; evidence alone never authorizes apply or phase advancement.
- Keep one phase active at a time: `01-planning` → `02-apply` (plus `02-test-author` in Dual-Track Parallel TDD) → independent `03-verify` → parent-only archive after explicit user approval. Never overlap implementation edits with verification of that candidate. If a required subagent is unavailable, stop as `BLOCKED`.
- **Parallel Discovery Fan-Out**: Launch independent `00-discovery` workers concurrently with distinct `discovery-<topic>.md` paths and disjoint `EVID-###` ranges; read all before planning.
- **Parallel / Dual-Track Apply**: Planning assesses parallelism from real project boundaries and user decisions. Before planning or dispatching parallel apply, read `references/parallel-apply.md` and pass its exact absolute path to planning, apply, and verify workers. Omit `mode` unless explicitly requested; never invent units outside `plan.md`.
- **Concurrent validation checks**: After their candidate is fixed, independent checks may overlap only when isolation is proven (no shared mutable ports, DBs, fixtures, files, or caches). Keep one final independent `03-verify` over the complete candidate and MINI set.
- **Skill assignments**:
  - `subagent-artifact-contracts` → every workflow worker.
  - `anti-overengineering` → `01-planning` and `02-apply` only (never `00-discovery`, `02-test-author`, or `03-verify`).
  - `tdd` → `02-apply` and `02-test-author` for code/test changes, and `01-planning` for test/regression strategy.
  - Applicable project-local skills (and `domain-driven-design` only for non-trivial business rules/boundaries, never CRUD/infra/UI-only).
- **Delegation & Circuit Breaker**: Follow `AGENTS.md`'s 7-field compact prompt contract (exact absolute paths once, reference artifact sections instead of repeating them). Stop dependent work on `BLOCKED` or unresolved decisions; relay facts/approved decisions via `subagent_run action: message` and ask the user for unmade decisions. Follow `AGENTS.md`'s failure/retry rules.
- **Pre-Mutation Summary Gate**: Before apply or any receipt/archive mutation, summarize exact targets, changes, exclusions, validation, and risks. Reuse explicit apply consent only while action, scope, authority artifact, and change identity remain covered; record author + message reference. `Configuration Lock`, commit/push, and archive consent remain separate.
- Verify every `MINI-###` independently against current behavior; never require saved TDD histories. Failed verification blocks advancement; return to apply only with applicable consent and remediation next action.
- Preserve historical artifacts; never auto-migrate or delete old changes.

## Execution Steps

1. Resolve exact change directory and next permitted action.
2. If local facts are missing, delegate `discovery.md` (or parallel `discovery-<topic>.md`); read evidence before planning.
3. Delegate `plan.md` with concrete acceptance, directory-based scope, `MINI-###` items, parallelism/Dual-Track assessment (`references/parallel-apply.md`), and `workflow_check` phase `plan` authorization (or explicit historical exemption). Direct `01-planning` to self-check and fix structural errors until `PASS`.
4. Independently run `workflow_check({ change_dir, phase: "plan" })`. A failing plan is a task failure under `AGENTS.md`'s recovery limits; `BLOCKED` stops advancement.
5. Read ready `plan.md`, present Pre-Mutation Summary, confirm/reuse explicit apply consent, record `workflow_record` `authorize` (with actual `plan_sha256`), verify `workflow_check` `apply`, and capture pre-apply `baseline`. Delegate `02-apply` (or staged/parallel units + `02-test-author` per `references/parallel-apply.md`, launching independent units concurrently in one turn).
6. Read all declared apply summaries and run `workflow_check` `surface`. Execute declared `Integration` (if any) after prerequisite writers settle and run `Integrated Validation` once on the joined candidate. For Dual-Track Parallel TDD failures, run the bounded Wave 2 remediation loop in `references/parallel-apply.md` (max 2 rounds; preserve all Wave 1 + Wave 2 executor IDs). Any unexplained delta, overlap, contract drift, or out-of-surface edit blocks verification. Record `workflow_record` `candidate` with all deliverables/deletions and every implementing session ID, verify `workflow_check` `verify`, then delegate one independent `03-verify`.
7. Read `verify.md`; require `Verification Result: PASS`, complete `MINI-###` evidence, and clean continuity snapshot. Record `workflow_record` `verify` with the reviewer's runtime session ID and run `workflow_check` `deliver`.
8. Ask for explicit archive approval only after passing verification; then run `workflow_record` `archive` directly (never delegated).

## Executable Checks (New Planned Changes)

Confirm `workflow-check` is enabled (`"workflow-check": true` in `.pi/extensions.json` for `Open Pi`, enabled in `Open full`, disabled in `Open minimal`). Both tools are `deferred` in the orchestrator (discover via `tool_search` or call via `codemode`); workflow workers receive read-only `workflow_check` directly. Missing required tools → stop as `BLOCKED` (never silently change config or fall back to shell).

```text
workflow_check({ change_dir, phase: "plan" })
workflow_record({ change_dir, action: "authorize", author, reference, plan_sha256 })
workflow_check({ change_dir, phase: "apply" })
workflow_record({ change_dir, action: "baseline", label })
# ... delegate apply ...
workflow_check({ change_dir, phase: "surface", baseline_id })
workflow_record({ change_dir, action: "candidate", executors: [impl_sessions...], files: [abs_deliverables...] })
workflow_check({ change_dir, phase: "verify" })
workflow_check({ change_dir, phase: "snapshot" })
workflow_record({ change_dir, action: "verify", executor: verify_session })
workflow_check({ change_dir, phase: "deliver" })
workflow_record({ change_dir, action: "archive", author, reference })
```

- `workflow_check` (`plan|apply|verify|deliver|snapshot|surface`) is read-only; `workflow_record` (`authorize|baseline|candidate|verify|archive`) is orchestrator-only and atomically updates `flow.json` (or executes atomic archive). Announce mutations under the Pre-Mutation Summary Gate.
- `authorize` binds `plan_sha256` to consent; any byte change invalidates reuse until the diff is reviewed (editorial changes inside original scope may re-record existing consent; material changes require renewed approval).
- `candidate` requires sorted `[absPath, state, hash]` deliverables from `surface` (including deletions), all declared READY apply summaries, all real runtime implementation session IDs (including Preparation, units, Integration, and Wave 2 remediations), and hashes `Project Contracts` (including unchanged read-only inputs). A new candidate clears prior verification while preserving `baselines`.
- `verify` rejects any verifier session matching an implementation executor (real runtime session IDs, not agent/model labels).
- Checks enforce structure and content continuity, not business correctness or OS sandboxing; tests, Surface Check, independent review, and explicit archive approval remain mandatory. Historical changes without `flow.json` are preserved without forced migration.

## Baseline-relative Surface Check

- Capture pre-apply metadata in `flow.json` via `workflow_record({ change_dir, action: "baseline", label? })` (no `/tmp/` files, never dereferences symlinks or stores raw contents/secrets; excludes `.git`, `node_modules`, `.gitignore`d paths, change artifacts, and secret patterns). Capture extra labeled baselines for retries or Wave 2.
- After apply, run `workflow_check({ change_dir, phase: "surface", baseline_id? })` (paginating `diagnostic_offset` on `next_offset`). It ignores unchanged pre-existing dirty files/symlinks, attributes deltas to `Writable Paths`, `UNIT-*`, or `Preparation/Integration`, flags out-of-surface/overlap/unassigned/symlink/contract-drift violations, and emits exact sorted `candidate_files`.
- Preserve all pre-existing work (never clean/stash/reset or demand a commit). Missing or stale baseline (`plan.md` changed) blocks rather than retrospective reconstruction.

## Archive Safety Checks

1. Confirm ready `plan.md`, passing `verify.md`, explicit user archive approval (`author`, `reference`), active source `openspec/changes/<change-slug>`, and absent destination `openspec/archive/YYYY-MM-DD/<change-slug>/`.
2. Execute via `workflow_record({ change_dir, action: "archive", author, reference, date? })` (never ad-hoc move scripts). It fail-closed enforces `deliver` + fresh `snapshot` continuity, zero unexpected symlinks, absent destination outside source, same-filesystem atomic `renameSync` (no cross-device copy/delete fallback), post-move size/SHA-256 verification, zero `.tmp` residue, archive metadata in `flow.json`, and post-move `deliver` pass.
3. Report the archive destination without creating a new phase artifact, Git mutation, or unrelated cleanup.

## Output Contract

Report only the relevant phase, result/blocker, artifact path, and next action or user decision.

## References

- `references/parallel-apply.md` — staged/parallel apply, Dual-Track Parallel TDD, and `Project Contracts`.
- `~/.pi/agent/AGENTS.md`
- `~/.pi/agent/skills/subagent-artifact-contracts/SKILL.md`
- `~/.pi/agent/subagents/{00-discovery,01-planning,02-apply,02-test-author,03-verify}.md`
