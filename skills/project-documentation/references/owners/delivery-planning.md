---
name: delivery-planning
description: "turn approved product requirements and architecture into outcome-oriented delivery plans. Use when creating roadmaps, small vertical increments, functional sprint goals, delivery policies, release sequencing, or a proportional Definition of Done; do not impose ceremonies, speculative dates, or unapproved scope."
license: Apache-2.0
metadata:
  author: j0k3r
  version: "1.5"
---

# Delivery Planning

## Activation Contract

Owns `docs/04-delivery/`. The only lifecycle owner that modularizes work into roadmap horizons (`Now`/`Next`/`Later`), vertical increments, and sprints. Activate for one bounded planning horizon or one small vertical module at a time. Never expand scope, invent dates/capacity, impose Scrum/Kanban/ceremonies unasked, or implement code. Follow `references/document-contract.md`, `anti-overengineering`, and `tdd` (when planning code work).

## Hard Rules

- Trace to approved product, requirement, architecture, and ADR IDs; stop if inputs or owners are unresolved.
- **Focused confirmation before every increment/sprint**: Ask focused questions first (never assume goal, scope, sequence, cadence, capacity, dependencies, validation/DoD, release boundary, or Git trace preference); recommend the simplest coherent option with trade-offs; present a mini-summary and wait for explicit user confirmation before writing/updating `03-increments/` or `04-sprints/`.
- Choose Scrum, Kanban/flow (`03-increments/` only; create `04-sprints/` only when sprints are explicitly selected), or hybrid only when justified. Roadmaps (`Now` concrete, `Next` directional, `Later` optional) are outcome maps, not date/feature promises.
- **Vertical slicing**: Slice by user journey, use case, outcome, or risk—never call frontend-only, backend-only, DB-only, or infra-only work a complete functional module. Linked enabling work is permitted only within the same coherent Sprint Goal with its own acceptance/DoD and never represented as user-complete value. If an item cannot reach Done inside one sprint, return to product/requirements to split semantically instead of planning a half-functional slice.
- **Git trace boundary**: Always recommend starting from a clean tree, keeping changes scoped to the increment/sprint, and linking the authorized commit hash back to the record once committed (never implies automatic commit/push authorization).
- **Validation & release gates**: Place change-type validation (`tdd` without saved RED/GREEN histories) plus applicable integration/security/ops checks in DoD. For data-affecting releases, state rollback safety or approved compatibility/restore/forward-fix owner (no unapproved migration). Record `release authorization: NOT_REQUESTED | APPROVED | BLOCKED` (potentially releasable ≠ release approval).
- **Blocking conditions**:
  - Pending required ADR → mark affected items `CONDITIONAL_NOT_COMMITTABLE` (unrelated traced work may proceed).
  - Unresolved material privacy incident or privacy guardrail breach → block `DONE`, release approval, and next dependent `ELIGIBLE` until owner records disposition + Validation/CR evidence.
  - Unresolved required validation or open `CR-####` → keep next dependent increment `BLOCKED` or `CONDITIONAL`.
  - `NOT_DONE` returns remaining work to bounded replanning (no silent carry-over).
- Never use velocity, story points, coverage, or DORA as proof of product value or individual performance quotas.

## Decision Gates

Resolve before writing: approved input IDs, team/capacity/dependencies, delivery model & cadence, user-confirmed goal & vertical slice, phase-term disposition, release/data/rollback/security risk, DoD, release authorization state, Git trace/commit preference, and decision owner.

## Execution Steps

1. Trace the bounded delivery decision to approved inputs and ask the focused question set + mini-summary confirmation before creating/updating any increment or sprint.
2. Create only required files under `docs/04-delivery/`:
   - `00-delivery-model.md` (chosen Scrum/Kanban/flow policies, cadence, WIP/interruption rules)
   - `01-roadmap.md` (`Now / Next / Later` outcome map with confidence and explicit non-commitments)
   - `02-definition-of-done.md` (shared risk-proportional quality floor)
   - `03-increments/0001-<functional-increment>.md` (`PLANNED | IN_PROGRESS | DONE | NOT_DONE | BLOCKED | CONDITIONAL_NOT_COMMITTABLE`)
   - `04-sprints/0001-<sprint-goal>.md` (only when sprints are explicitly selected)
3. Record planned validation upfront (`Observed execution evidence: None` until an authorized Pi workflow runs); when execution completes, record final check results, linked commit hash (or `Not created — <reason>`), `DONE | NOT_DONE | BLOCKED`, product-validation status (`NOT_REQUIRED | REQUIRED | COMPLETED | BLOCKED`), CR dispositions, release authorization, and next-increment eligibility (`ELIGIBLE | BLOCKED | CONDITIONAL`).
4. Validate against the shared structural checklist and stop before implementation or release.

## Output Contract

Respond concisely without a separate skill-use header: state the delivery document(s) created or updated, delivery model/goal/vertical slice, user decisions confirmed or open, Git trace / commit hash status (if applicable), planned or observed validation status, validation run on docs, and one next permitted action.

## References

- `~/.pi/agent/skills/project-documentation/references/document-contract.md`
- `~/.pi/agent/skills/tdd/SKILL.md`
- `~/.pi/agent/skills/anti-overengineering/SKILL.md`
