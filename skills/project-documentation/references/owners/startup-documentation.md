---
name: startup-documentation
description: "initialize numbered modular Markdown documentation for a new software application or startup project after project-documentation routes the request. Use for new-project lifecycle setup; do not use as the broad documentation router."
license: Apache-2.0
metadata:
  author: j0k3r
  version: "1.5"
---

# Startup Documentation

## Activation Contract

Internal lifecycle module selected by `project-documentation` for new-app/startup documentation setup (not the broad router and not a Pi execution workflow). Follow `references/document-contract.md` for all shared rules, numbering, metadata, phase-terminology handling, and validation.

Use `existing-project-onboarding` to reconstruct an existing codebase; use `product-discovery` when problem/users/assumptions remain unclear.

## Change Intake Routing

Route only the first unresolved decision; reuse approved docs without restarting the lifecycle:

| Requested change | First canonical owner / action |
|---|---|
| Bug with approved behavior/AC | Trace req/AC IDs → Pi workflow (`RED → GREEN → REFACTOR`); reopen docs only if evidence challenges them. |
| Bug with missing/ambiguous behavior | `requirements-definition` before implementation. |
| Feature inside approved product scope | `requirements-definition`. |
| New capability, journey, or scope expansion | `product-definition`. |
| Uncertain problem, audience, or value | `product-discovery` (+ `product-validation` for bounded experiment). |
| New/changed architecture driver, boundary, or deployment | `architecture-definition`. |
| Significant technology, dependency, vendor, or integration choice | `technical-decisions`. |
| Approved change ready for increment/sprint/flow | `delivery-planning`. |
| Outcome/conformance evidence or learning decision | `product-validation`. |
| Existing codebase without trustworthy baseline | Principal-only `existing-project-onboarding`. |

## Implementation Readiness Gate

Before routing lifecycle-backed work to code execution, assemble one compact inline readiness packet (no new doc): approved behavior/AC IDs (or inline contract), exact scope/exclusions, required architecture/ADR decisions, change-type validation expectations, DoD if relevant, `Blockers: None`, and selected Direct Orchestrator or Planned Workflow route. Readiness proves bounded inputs, not apply consent.

## Hard Rules & Execution Steps

- Apply `references/document-contract.md` and `anti-overengineering`. Load only the single canonical owner needed now—never scaffold empty groups or expand the entire lifecycle.
- Ask one concise grouped questionnaire (simplest viable option first, explicit trade-offs) for unresolved user-owned choices: language, current decision, phase-term disposition, owner, and whether to update an existing doc vs create a new one.
- Keep ownership clean: Discovery/Product never contain architecture, tech stack, or delivery slices; Product owns outcome intent while Validation owns operational metrics; Architecture owns views while Technical Decisions owns ADRs/tech choices.
- Validate against the shared structural checklist in `references/document-contract.md` and stop once the current doc/routing decision is complete.

## Output Contract

Respond concisely without a separate skill-use header: state the lifecycle group and canonical document path(s) created or updated, decisions resolved or still open, key trace links, structural validation run, and one next permitted action (or `None`).

## References

- `references/document-contract.md`
- `~/.pi/agent/skills/anti-overengineering/SKILL.md`
- `~/.pi/agent/skills/cognitive-doc-design/SKILL.md`
- `~/.pi/agent/AGENTS.md`
