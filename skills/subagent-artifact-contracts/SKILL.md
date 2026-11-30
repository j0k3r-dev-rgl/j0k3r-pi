---
name: subagent-artifact-contracts
description: "define canonical discovery and Planned Workflow Markdown artifacts. Use when delegating to subagents, formatting discovery.md, plan.md, apply.md, or verify.md, defining Execution Scope boundaries, or producing compact READY/BLOCKED handoffs."
license: Apache-2.0
metadata:
  author: j0k3r
  version: "3.0"
registry:
  category: "workflow"
  domains: "subagents, markdown-artifacts, openspec, handoff-contracts, execution-scope"
  paths: "subagents/**/*.md, openspec/changes/**/*.md, openspec/archive/**/*.md, skills/subagent-artifact-contracts/SKILL.md, skills/work-workflow/SKILL.md, AGENTS.md"
  keywords: "subagent artifact contract, compact handoff, handoff format, discovery.md, artifact path, next action, workflow status, execution scope, planned-workflow, apply.md, verify.md"
  phases: "apply, verify, archive"
  related: "work-workflow, skill-authoring"
  priority: 94
---

# Subagent Artifact Contracts

## Activation Contract

Use before producing or validating a governed Markdown artifact/handoff, or when editing definitions that consume these contracts.

## Canonical Scope

Own artifact structure, status, execution-scope fields, evidence, and handoffs. Routing, authorization, and phase advancement remain in `AGENTS.md` and `work-workflow`.

## Hard Rules

- Use English for reusable workflow artifacts and all handoffs. Research/news reports follow their explicitly assigned language.
- Reference these templates rather than copying them into agent definitions.
- `READY` requires concrete paths, IDs, evidence and commands required by the artifact; no placeholders or invented authority.
- **Circuit Breaker**: Missing material evidence, unresolved decisions, scope ambiguities, or required choices stop dependent work immediately. If `ask_orchestrator` is available, ask the exact question and wait in the same session; otherwise, or if the response does not resolve the blocker, return `BLOCKED`. Resume only within supplied authority; never guess, invent requirements, or treat a factual answer as new implementation/configuration permission. Actual failed/unexecuted required checks remain blockers until resolved.
- Each artifact-producing agent writes only its assigned artifact. `02-apply` (and `02-test-author` in Dual-Track Parallel TDD) additionally edit only their authorized writable paths. Archive belongs to the orchestrator, not a subagent; its safety checks live in `work-workflow`.
- Discovery leaves project files unchanged except for its exact assigned `discovery.md` and creation of that artifact's parent directory.
- Artifact status and handoff status must agree. Successful handoffs contain no repeated evidence, file inventories, or summaries.
- `Configuration Lock` and Git authorization still apply even when a path appears in Execution Scope.

## Execution Steps

1. Read the exact authority artifacts and skills assigned by the delegation.
2. Confirm the output path and approved write boundary before mutation.
3. Apply the shared blocks and artifact-specific sections below.
4. Validate concrete evidence, scope, IDs, and status before returning.
5. Return only the canonical Handoff block.

## Output Contract

Delegated artifact-producing results return only the Handoff block below; do not append a skill-use report. Reviews of this contract itself use an ordinary concise review response.

## Shared Blocks

### Workflow Status

Every governed workflow artifact starts with this block, with no preceding text:

```markdown
## Workflow Status
- Status: READY | BLOCKED
- Blockers: None | <specific blocker>
```

`READY` requires `Blockers: None`. `BLOCKED` names the missing evidence, authority, or material decision.

### Execution Scope

`plan.md` includes this block before implementation:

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

- Keep exact labels; actual values are plain text, without code spans, quotes, or placeholder wrappers.
- Root is absolute. Keep Allowed Paths and Writable Paths as the stable labels, but express implementation scope as directory roots (with /** for the whole subtree), not predicted file inventories.
- Choose the narrowest common parent that covers the approved work. For example, module/controllers, module/services, and module/tests become module/**. Do not list children already covered by a parent.
- Explicit user restrictions to particular files or narrower paths take precedence over parent consolidation; never broaden them for brevity.
- Prefer one work area; use multiple roots only for genuinely separate areas. Paired production and separate test roots (for example, `src/**` and `test/**`) are a normal code-change boundary: include the dedicated test root in `Writable Paths` whenever a narrow module parent does not already cover it. Do not silently broaden to the repository root when that materially exceeds the approved boundary; ask for clarification instead.
- Allowed Paths covers read access, including the writable work area and only necessary additional read-only roots. Writable Paths is the smaller modification boundary. Required artifacts and assigned skills remain exact, separately authorized inputs/outputs. Exact canonical/required inputs cited by authorized governing artifacts or assigned skills are task-bound read-only inputs under AGENTS.md; for example, an assigned skill's required skill-template.md may be read without a parent roundtrip. This never grants editing or authority to follow arbitrary references.
- The subagent selects files to inspect, create, edit, or delete within that boundary as needed for the approved behavior. Directory access does not authorize unrelated cleanup, configuration changes, or destructive work outside the goal. Stop and request expansion before leaving the boundary.
- Allowed Bash contains exact authorized commands and/or a narrowly described read-only validation allowance for task-relevant reads/stat/hash of authorized paths and read-only Git identity, or the sole item `None` when no shell commands are permitted. For code or test changes, `Allowed Bash` may also authorize a bounded focused test-runner invocation scoped to authorized test roots under `Root` (for example, running the repository's established test runner on a single test file inside `test/**`) alongside exact regression/typecheck commands, so `02-apply` can iterate RED → GREEN cycles without `01-planning` predicting new test filenames upfront. `None` is not executable. An allowance must bound paths, operations, and exclusions; it is not a generic shell grant. Without an allowance, exact commands remain authoritative. A sole None, explicit “only diff”, or other tighter restriction prevails over defaults; existing exact-command scopes need no historical rewrite.
- Notes describe exclusions and constraints; writable configuration paths still require explicit configuration authorization. Read-only allowances exclude command/substitution injection, untrusted shell interpolation, destructive commands, credential/environment inspection, network/external writes, and silent traversal expansion. Actual tool/security gates prevail; read-only Git identity never permits Git mutation.
- This is an authorization contract, not a claim that every tool is technically sandboxed.

### Handoff

Every governed delegated result returns exactly:

```markdown
## Handoff
- Status: READY | BLOCKED | FAILED
- Artifact: <exact artifact path or None>
- Blockers: None | <one concise blocker or failure>
- Next action: <one permitted action or None>
```

No text follows this block. Evidence belongs inside the artifact. If required output authority remains missing after the Circuit Breaker question/fallback, return `BLOCKED` with `Artifact: None`; do not invent a path. If multiple blockers exist, detail them in the artifact when possible and name the primary one here.

## Evidence-First File Access

- Scope paths are boundaries, not proof that files exist. Confirm inferred paths before reading; resolve unexpected symlinks before following them rather than silently widening access. Exact cited inputs grant only task-bound reading, not recursive authority, unrelated skill scans, or secret access. Perform permitted reads/stat/hashes directly within the applicable scope; ordinary identity checks do not require a parent relay.
- Treat `ENOENT` as `NOT_FOUND`; do not retry guessed filename variants.
- Use concrete file/line, symbol, command, revision, or source references. Distinguish observed facts from inference.
- Keep raw secrets, credentials, and unrelated private data out of artifacts.

## Artifact Templates

### `discovery.md`

The orchestrator assigns an exact absolute `openspec/changes/<change-slug>/discovery.md` path before delegation. Reuse the active change directory; otherwise assign a bounded topic slug. Do not overwrite another investigation. Update an existing discovery only when assigned to that same investigation; preserve stable evidence IDs and mark superseded findings.

Sections after Workflow Status:

1. Question & Scope — question, approved directory roots, exclusions, and inspected revision/date when available. Use the same parent consolidation rule; select relevant files during investigation, not in a preassigned inventory.
2. Findings — evidence items below.
3. Unknowns & Limits — unresolved facts, confidence limitations, graph/fallback limits when applicable.
4. Recommended Next Action — one recommendation, not an authorization.

```markdown
### EVID-001: <finding>
- Source: <exact file/line, symbol, command, or source locator>
- Fact: <observed fact; label inference explicitly>
- Relevance: <why this answers the question>
- Confidence: HIGH | MEDIUM | LOW
```

`READY` means the bounded investigation is complete and consumable, not that implementation is approved. Material missing evidence needed to answer the question means `BLOCKED`. Investigation-only work may stop here; do not create other workflow artifacts automatically.

### `plan.md`

Sections after Workflow Status:

1. Goal
2. Scope & Exclusions
3. Execution Scope
4. `MINI-###` items with Contract, Acceptance, Canonical sources, Validation, Depends on
5. Project Contracts (when cross-unit interfaces are involved) — exact canonical project files outside workflow artifacts; include relevant modular fragments, never a duplicate specification in plan.md
6. Apply Sequence (optional) and Parallel Units (optional) — preparation/integration MINI groups and concurrent units with disjoint write surfaces
7. Integrated Validation (for new parallel plans) — Owner and concrete Command permitted by Allowed Bash
8. Risks & Constraints — include the parallelism assessment and inherited user organization/executor decisions
9. Open Decisions
10. Next Permitted Action

Before planning or executing parallel work, read `../work-workflow/references/parallel-apply.md` for the canonical sequence, ownership and project-contract rules. Parallel Units uses one bullet per unit: `- UNIT-A: MINI-001, MINI-002 | Writable: /abs/root/module-a/**`. Multiple surfaces use ` ; `; exact files are allowed for independent siblings in the same directory. Every concurrent surface must be disjoint and inside Execution Scope Writable Paths. Prefer directory roots and preserve explicit user choices; never have two workers edit the same file.

Optional Apply Sequence contains exactly `- Preparation: MINI-###, MINI-###` and `- Integration: MINI-###` (or None for an absent stage). With it, at least two units are required and every MINI belongs once to a stage or unit—except in **Dual-Track Parallel TDD**, where behavioral MINIs may be shared exclusively between a matching test/implementation pair (`UNIT-TESTS` and `UNIT-IMPL`, or matching suffixed pairs `UNIT-TESTS-<SUFFIX>` and `UNIT-IMPL-<SUFFIX>`) with strictly disjoint `Writable:` surfaces. Preparation depends only on itself; units may depend on preparation and themselves (or the same Dual-Track pair), not other peers/integration; integration follows the join. Without it, legacy Parallel Units retains all-MINI ownership (with the same Dual-Track pair exception) and no cross-unit dependencies. New parallel plans and Dual-Track Parallel TDD plans include Integrated Validation with `- Owner: ...` and `- Command: ...`; the checker requires both for Apply Sequence and Dual-Track plans. No empty optional sections or new phase is necessary.

Project Contracts is a bullet list of exact absolute files inside Root/Allowed Paths and outside openspec/workflow artifacts. Creation/update belongs to an authorized apply MINI, never an extra write by 01-planning. Reuse project conventions, types and schemas, documenting behavior modularly without imposing HTTP/OpenAPI or generators. The orchestrator validates and pins the same file identities before consumers launch, then rechecks at fan-in. Candidate capture additionally hashes these references, including unchanged inputs. Missing/changed contracts stop dependent work; no worker silently revises a shared agreement. One independent verifier reviews the complete candidate and integration. An unresolved decision pauses affected work, not isolated independent approved units; the live-question channel and existing recovery limits still apply.

Use this minimal syntax example as the starting shape; replace its example root, behavior, sources, and commands with approved task-specific values before returning READY. Keep MINI field labels and a non-empty value on the same line; indented details may follow. When all decisions are resolved, Open Decisions contains only the literal `None`; put approved decisions in the relevant MINI, not after that sentinel.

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

For new Planned changes, `01-planning` calls `workflow_check` with the assigned absolute `change_dir` and `phase: "plan"` before its READY handoff. Resolve concrete paths before execution; placeholders above are documentation, not tool inputs. Fix structural defects in the assigned plan and recheck within the same invocation. A missing or unauthorized tool, or a failed required check, means BLOCKED, not unchecked READY. Workers use the exact allowlisted, read-only `workflow_check` directly if the extension registered it; the allowlist cannot enable a disabled extension. All `workflow_record` actions belong to the orchestrator. Never weaken the checker. The orchestrator still performs its own plan gate.

Resolve material product questions with the user; record approved decisions in the relevant contract item and unresolved questions under Open Decisions. Missing material decisions make the plan BLOCKED, not permission to invent acceptance or introduce another review phase. Existing product documents may be cited as inputs, never required solely to replace a removed phase.

Every item has concrete acceptance, validation, and dependencies (`None` when absent). Define tests and regression checks, not TDD-history deliverables; `AGENTS.md` owns the method-versus-reporting rule. Execution Scope owns the directory boundary once; do not require per-item file lists or repeat directory inventories. File/symbol references may be evidence or explicit user constraints, not an obligatory implementation prescription. Reference `discovery.md` evidence IDs directly when available. Include only technical decisions necessary to implement; do not recreate a multi-document specification lifecycle inside this file. Split or clarify excessive scope with the user.

### `apply.md`

Sections after Workflow Status:

1. Workflow & Authorization — change slug, authority plan, and who approved the action/scope with a time or message reference; capture applicable existing consent rather than requiring duplicate approval. For new Planned changes, reference the plan SHA-256 in the orchestrator-owned flow.json receipt and the implementation's real task/nested-session identity from runtime metadata (including attempt when relevant), not just the role or model.
2. Implementation Summary — concise implemented outcome and covered `MINI-###` IDs; list actual created/modified/deleted files once.
3. Final Validation — commands actually run, aggregate outcomes including failures/skips, and required checks still pending with their assigned phase/owner.
4. Deviations & Residual Risks — only actual deviations, unresolved risks, or blockers; `None` when absent.
5. Candidate Identity — base revision and current candidate identity needed to verify the implementation.
6. Next Permitted Action

Keep the artifact compact. With Parallel Units, each worker writes `apply-<UNIT-ID>.md` covering only its unit. When Wave 2 remediation updates an existing unit summary (`apply-UNIT-IMPL.md` or `apply-UNIT-TESTS.md`), append the remediation outcome and preserve **every** Wave 1 and Wave 2 runtime task/session identity so candidate capture records all implementing executors. Declared preparation/integration workers write `apply-preparation.md`/`apply-integration.md` with the same compact sections and their actual session identities. Each stage/unit uses a separate executor; no worker writes another's artifact. Preparation records validated canonical contract file identities; integration records the joined checks and any sequentially authorized edits. New contract documentation is an implementation deliverable inside the project's approved writable scope, not a workflow artifact. No monolithic apply.md is required. Do not create per-scenario implementation evidence matrices, TDD-cycle histories, raw logs, transcript excerpts, or routine attempt records. Reference existing test reports only when needed to explain a failure or limitation. Acceptance-level proof belongs to independent `verify.md` and, where required, the live acceptance artifact—not a second copy in apply.

`READY` means the approved implementation is complete and the required apply-phase validation has passed, so the candidate can enter acceptance/verification; it is not final delivery approval or a claim that later HTTP/independent verification already passed. Missing TDD history is not a blocker under `AGENTS.md`. Actual defects, unmet implementation acceptance, and failed/unexecuted required apply checks remain blockers. Previously written artifacts remain consumable without a formatting-only rewrite.

### `verify.md`

Sections after Workflow Status:

1. Verification Result
2. Contracts & Candidate Reviewed — actual plan/candidate and canonical project-contract identities and the reviewer's runtime task/nested-session identity; compare it with every implementing session, including preparation, all units and integration. A different model is neither necessary nor sufficient for independence.
3. Evidence Matrix — one row per `MINI-###`, acceptance checks, evidence, PASS or issue
4. Acceptance Coverage — gaps or exceptions only; otherwise reference the matrix
5. Implementation & Final Validation Review — validation outcome and discrepancies, not copied acceptance proof
6. Issues & Required User Decision
7. Applicable Code & Scope Compliance — relevant scope findings only
8. Post-Verification Continuity Snapshot

Only `Verification Result: PASS` can produce READY. Independently verify every `MINI-###` against `plan.md` using current code, tests, and applicable live acceptance; do not rely only on apply's claims. Review final validation and relevant code/scope compliance, not the implementer's TDD chronology or whether it was recorded. Any incomplete/failed required functional check blocks advancement. The evidence matrix owns acceptance proof; do not duplicate it in the remaining sections.

The continuity snapshot records exact verified deliverables and declared canonical project-contract inputs (deduplicated), excluding the verification artifact itself and unrelated files. Review provider and consumer conformance and real integrated behavior, not only matching mocks; never finish integration implementation during verification. For new Planned changes, compute the continuity snapshot directly using read-only `workflow_check({ change_dir, phase: "snapshot" })` (following `diagnostic_offset` pagination whenever `next_offset` is returned so 70–100+ files are retrieved losslessly) instead of ad-hoc shell/`node -e` hashing scripts; it runs the canonical encoding below and checks `flow.json` continuity without writing files. When `workflow_check` is unavailable for a historical exemption, verify may compute approved deliverable identities directly under the applicable exact command or bounded read-only validation allowance; no parent relay is required. Tighter restrictions and actual tool/security controls prevail; if scope does not permit the calculation, stop and ask for the missing authority. For new snapshots, use this deterministic encoding:

- Each record is a three-string array `[absolutePath, state, hash]`: normalized absolute path, `present` with lowercase SHA-256 of raw file bytes, or `absent` with an empty hash for a required deletion. Reject duplicate paths, unreadable files, directories, and unexpected symlinks; absence means ENOENT, not any read error. If a symlink is an approved deliverable, define its explicit identity/encoding before verification rather than silently hashing its target.
- Sort by `absolutePath` using JavaScript string comparison (`a < b`, not locale-dependent sorting). The aggregate is SHA-256 of the UTF-8 bytes of `JSON.stringify(sortedRecords)`, with no indentation, BOM, or trailing newline. Include the records and aggregate once; counts are derived, not separately maintained evidence.
- Record the exact reproducible invocation: `workflow_check({ change_dir: "<exact-abs-change-dir>", phase: "snapshot" })` (for new Planned changes) or, for historical exemptions, the complete read-only command actually executed with concrete deliverable paths and all calculation code (or an existing versioned script plus its exact invocation). It must reproduce every record and the aggregate without parsing prose, ellipses, omitted code, or locale assumptions. Rerun that same check immediately before archive/delivery (`workflow_record action="archive"` runs it automatically for new Planned changes); any record/aggregate drift invalidates continuity and blocks that boundary.

Preserve historical snapshots and their recorded encoding; do not rewrite or reverify them solely to adopt this format. If their original calculation cannot safely be reproduced, report the missing evidence and stop at the continuity boundary. A matching snapshot is not functional acceptance. If safe snapshot evidence cannot be obtained, return BLOCKED.

## Structured Receipt Boundary

For new Planned changes, `work-workflow` owns `workflow_record` operations (`authorize`, `baseline`, `candidate`, `verify`, `archive`) that maintain `flow.json` and perform explicitly approved atomic archive; workers never call that tool or edit the receipt alongside their assigned artifact. `workflow_check` supplies read-only gates (`plan`, `apply`, `verify`, `deliver`) and read-only continuity/surface inspection (`snapshot`, `surface`) to both the orchestrator and authorized workers; these do not replace required tests or acceptance. The receipt links the approved plan digest, user consent reference, metadata-only pre-apply baselines, integrated candidate records, apply-artifact digests, implementing executor identity, independent verification identity/artifact digest, and post-move archive approval metadata. It complements these Markdown contracts; it is not a second acceptance matrix or proof of actual user approval.

Only record actual runtime identities and granted consent. Missing identity is an evidence gap, not permission to invent a session ID. Do not migrate historical artifacts just to add receipts. Direct Orchestrator work does not acquire a mandatory Planned lifecycle or independent-verifier requirement.

## References

- `~/.pi/agent/AGENTS.md` — authorization and delegation.
- `~/.pi/agent/skills/work-workflow/SKILL.md` — lifecycle.
- `~/.pi/agent/subagents/` — consuming agent definitions.
