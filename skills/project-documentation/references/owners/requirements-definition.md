---
name: requirements-definition
description: "translate approved product capabilities into small, traceable functional, quality, and constraint requirements. Use when defining requirements, acceptance criteria, user questions, quality attributes, or constraints as Markdown records; do not choose architecture, technology, or implementation."
license: Apache-2.0
metadata:
  author: j0k3r
  version: "1.3"
---

# Requirements Definition

## Activation Contract

Owns `docs/02-requirements/`. Use for one small vertical functional capability or one coherent quality/constraint family at a time after product scope is approved. State *what* must be true and *how* it is accepted—never prescribe architecture, frameworks, tables, migrations, sprints, or code. Follow `references/document-contract.md` and `anti-overengineering`.

## Hard Rules

- Require approved parent product artifacts; every functional requirement must trace to an approved capability, journey, outcome, MVP hypothesis, or mandatory constraint.
- Ask the user before defining business rules, actor permissions, error/boundary behaviors, data obligations, quality targets, compatibility, or acceptance criteria.
- Assign immutable stable requirement and acceptance IDs (`REQ-####`, `REQ-####:AC-##`). Keep each functional record focused on one small independently verifiable vertical slice (normal behavior, alternatives, errors, boundaries, permissions, data effects—no speculative future cases).
- Specify only quality categories justified by user impact, risk, regulation, contract, or release level, using measurable scenarios (context, stimulus, response, measure, evidence source). Never invent scale/latency/SLA targets.
- Distinguish per-requirement acceptance criteria from Delivery's shared Definition of Done. Keep migration mechanisms out (record only data-preservation/compatibility outcomes).

## Decision Gates

Resolve before writing: parent product IDs, behavior slice, business rules/permissions, expected/error/boundary/data outcomes, justified quality/regulatory/compatibility obligations, concrete acceptance examples, dependencies, phase-term disposition, and decision owner. Stop if parent scope is unapproved/contradicted, quality targets lack basis, or scope expands.

## Execution Steps

1. Identify one approved capability slice or quality/constraint family and ask one grouped questionnaire for unresolved rules/boundaries/acceptance.
2. Create or update only required files under `docs/02-requirements/`:
   - `00-requirements-index.md` (concise ID/status/path/trace registry, never duplicate specs)
   - `01-functional/0001-<capability-slice>.md`
   - `02-quality/0001-<quality-area>.md`
   - `03-constraints/0001-<constraint>.md` (only when explicitly applicable)
3. Keep acceptance criteria observable and implementation-neutral, run the shared structural validation checklist, update the index, and state the next owner.

## Output Contract

Respond concisely without a separate skill-use header: state the document(s) and stable requirement/acceptance IDs created or updated under `docs/02-requirements/`, parent product links, resolved or open user decisions, validation run, and one next permitted action.

## References

- `~/.pi/agent/skills/project-documentation/references/document-contract.md`
- `~/.pi/agent/skills/anti-overengineering/SKILL.md`
