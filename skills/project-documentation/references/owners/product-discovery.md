---
name: product-discovery
description: "guide evidence-based discovery for a new app, startup idea, or proposed feature whose problem, users, evidence, or critical assumptions remain unclear. Use when a user has an idea, wants to create an app, validate a startup idea, or define the problem and users; do not prematurely define an MVP, architecture, or technology stack."
license: Apache-2.0
metadata:
  author: j0k3r
  version: "1.3"
---

# Product Discovery

## Activation Contract

Owns `docs/00-discovery/` (except `05-existing-project/`, owned by `existing-project-onboarding`). Use when problem, target users/stakeholders, behavior evidence, or critical assumptions are unclear. Do not use once an approved baseline answers the decision, and never define MVP scope, requirements, architecture, stack, sprints, or code here. Follow `references/document-contract.md` and `anti-overengineering`.

## Hard Rules

- Start from the exact decision discovery must inform; ask the user before defining users, problems, outcomes, market claims, evidence thresholds, or direction.
- Prefer observed behavior, current alternatives, commitments, and costs over praise or hypothetical interest; never treat interview count as a universal threshold or name a proposed feature as the problem.
- Test only material weakly-evidenced assumptions using the least expensive ethical test first. Branded methods (JTBD, OST, personas, Lean Canvas) are optional, never mandatory.
- Before collecting personal data, require approved purpose plus applicable lawful/consent, minimization, access, retention, deletion, and redaction boundaries.
- Keep `04-product-direction.md` provisional until explicit user approval promotes selected elements into `product-definition`. Approving a hypothesis for `product-validation` testing does not promote it to product intent.

## Decision Gates

Resolve before creating docs: language, decision to inform, suspected stakeholders, problem context/alternatives, phase-term disposition, research scope/sources/privacy bounds, evidence threshold, and decision owner. Stop when only a solution is supplied with unknown problem, multiple viable segments compete, unauthorized access/spending/data is needed, or the next step belongs downstream.

## Execution Steps

1. State the decision to inform and ask one concise grouped questionnaire for missing inputs.
2. Create only required files under `docs/00-discovery/`:
   - `00-opportunity.md` (problem, segment, desired outcome, constraints, non-goals, open questions)
   - `01-users-and-stakeholders.md` (only when distinct roles materially affect decisions)
   - `02-evidence/0001-<topic>.md` (with full provenance per `document-contract.md`)
   - `03-assumptions/0001-<topic>.md` (importance, evidence, confidence, smallest test, decision impact)
   - `04-product-direction.md` (provisional, only once evidence supports proposing direction)
3. Link by stable IDs, run the shared structural validation checklist, and propose the smallest next action (more evidence, product definition after approval, pivot, pause, or stop).

## Output Contract

Respond concisely without a separate skill-use header: state the document(s) created or updated under `docs/00-discovery/`, decision informed, key evidence/assumptions/unknowns, open user decisions or recommended direction, validation run, and one next permitted action.

## References

- `~/.pi/agent/skills/project-documentation/references/document-contract.md`
- `~/.pi/agent/skills/anti-overengineering/SKILL.md`
