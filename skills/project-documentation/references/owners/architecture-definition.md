---
name: architecture-definition
description: "define evidence-driven software or startup architecture documentation, including architecture drivers, system context, boundaries, data and trust boundaries, and deployment views. Use when defining architecture, system context, responsibilities, data flows, trust boundaries, or deployment structure; do not select unjustified technologies or speculative scale mechanisms."
license: Apache-2.0
metadata:
  author: j0k3r
  version: "1.3"
---

# Architecture Definition

## Activation Contract

Owns `docs/03-architecture/00-architecture-drivers.md` through `04-deployment-view.md`. Use only to the depth required by approved requirements, material risks, and the next technical decision. Route ADRs, technology/vendor/dependency selections, and integrations to `technical-decisions`. Follow `references/document-contract.md` and `anti-overengineering`.

## Hard Rules

- Use approved product/requirement/constraint IDs as drivers; link targets without redefining them. Ask the user before choosing boundaries, ownership, deployment shape, data placement, trust/security posture, or trade-offs.
- Express drivers as measurable scenarios (stimulus, context, artifact, response, measure/unknown, priority, owner) and mark non-negotiable legal/security/privacy/recovery rules as knockout constraints.
- Prefer the smallest reversible architecture (e.g., modular single deployment while uncertain); always show the simpler viable alternative before adding deployables, datastores, queues, caches, or gateways. Model functional boundaries, not speculative microservices.
- Classify data and trust boundaries before deciding sensitive storage/flows. For **AI/agent apps only**, include tool permissions, prompt/instruction boundaries, retrieval/vector/embedding context, memory, human-approval gates, and external execution boundaries.
- For security/privacy-relevant surfaces, include a proportionate threat/risk assessment (covering privacy-only harms like profiling/excessive observability when relevant) with disposition (`MITIGATE | ACCEPT | TRANSFER | DEFER`), decision owner, linked req/ADR, and verification/incident-response ownership (`ACCEPT`/`DEFER` require review/expiry trigger and owner).
- Keep diagrams text-reviewable (Markdown/Mermaid). Describe operational deployment capabilities without picking vendors unless approved by ADR.

## Decision Gates

Resolve before writing: approved req/constraint IDs, critical flows, actors/external systems, data classes/retention/trust zones/threats (and conditional AI/agent surfaces), team/budget/ops constraints, measurable or unknown quality targets, and risk owner. Stop if requirements are missing/contradictory, targets lack basis, or a technology/vendor choice belongs in an ADR.

## Execution Steps

1. Trace the exact architecture question to approved requirement IDs; ask one grouped questionnaire for missing drivers, trust facts, and trade-offs.
2. Create only required views under `docs/03-architecture/`:
   - `00-architecture-drivers.md` (prioritized drivers, linked req/constraint IDs, knockouts, review triggers)
   - `01-system-context.md` (actors, external systems, exchanges, trust relationships, Mermaid context diagram)
   - `02-system-boundaries.md` (functional responsibility boundaries, permitted deps, invariants, non-boundaries)
   - `03-data-and-trust-boundaries.md` (data classes, flows, trust zones, retention/deletion, AI/agent trust surfaces, proportionate threat/risk dispositions)
   - `04-deployment-view.md` (required deployables, envs, config/secrets ownership, build/deploy/rollback/restore, observability, security/privacy verification & incident ownership)
3. Route significant tech/vendor choices to `technical-decisions` ADRs, validate Mermaid/traceability/simplicity, and state the next action.

## Output Contract

Respond concisely without a separate skill-use header: state the architecture view(s) created or updated, approved requirement/constraint IDs traced, key drivers/trade-offs/threat dispositions resolved or open, simpler baseline considered, ADRs needed (if any), validation run, and one next permitted action.

## References

- `~/.pi/agent/skills/project-documentation/references/document-contract.md`
- `~/.pi/agent/skills/project-documentation/references/owners/technical-decisions.md`
- `~/.pi/agent/skills/anti-overengineering/SKILL.md`
