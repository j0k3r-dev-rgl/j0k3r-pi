---
name: technical-decisions
description: "evaluate and record one significant technical decision at a time using numbered ADRs. Use when choosing or documenting architecture, languages, frameworks, libraries, datastores, vendors, dependencies, protocols, or integrations; make trade-offs explicit and preserve user ownership of material decisions."
license: Apache-2.0
metadata:
  author: j0k3r
  version: "1.6"
---

# Technical Decisions

## Activation Contract

Owns `docs/03-architecture/decisions/` (ADRs) and `docs/03-architecture/integrations/`. Use for one architecturally significant choice at a time (shape, language, runtime, framework, datastore, protocol, vendor, build-vs-buy, external API, security mechanism, operational platform, or material AI/agent provider/tooling/vector-store choices affecting risk, data, cost, or reversibility). Skip reversible local implementation details. Follow `references/document-contract.md` and `anti-overengineering`.

## Hard Rules

- Evaluate one coherent decision at a time; ask the user before selecting criteria, knockouts, alternatives, cost commitments, lock-in, risk acceptance, or final technology.
- Ground in approved requirement IDs, architecture drivers, team skills, budget, data obligations, and explicit provisional delivery constraints (labeled provisional when no final delivery plan exists).
- Present the **simplest viable option first** and explain why it fails before recommending anything more complex; count full operational burden (testing, deploy, rollback, restore, upgrades, monitoring, patching, support) as product cost. Never prescribe microservices, queues, CQRS, caches, K8s, or feature flags without a current unmet driver.
- **Spikes**: Time-box only when results can change the decision; predeclare question, test, pass/fail criteria, and cap. A spike never silently becomes production code (code changes require separate authorization + `tdd`).
- **Dependencies & supply chain**: Evaluate maintenance, license, transitive deps, EOL, and vulnerability response. When release integrity is material, include risk-proportional inventory/provenance across runtime libraries, build plugins, CI actions, base images, toolchains, and generators—plus security verification and incident-response ownership (without mandating SLSA or a specific vendor).
- **Integrations**: Evaluate applicable data classification/privacy, auth/scopes, secrets, contract versioning, limits/retries/idempotency/outage/fallback, SLA, cost, and exit/termination (including retained-data deletion/retention and access revocation).
- Supersede approved ADRs via `Supersedes`; never rewrite history or reuse retired IDs. An ADR authorizes a decision, never implementation or migration.

## Decision Gates

Resolve before writing: decision owner, traced requirements/drivers, team/budget/ops constraints, viable alternatives incl. simplest baseline, knockouts/trade-offs, evidence/spike need, reversibility/exit/security/privacy risk, and revisit trigger. Stop when inputs are missing, multiple user-owned trade-offs compete, or spending/contracts/migration lack authorization.

## Execution Steps

1. State the single decision, owner, and trace links; ask one grouped questionnaire for unresolved criteria, alternatives, risks, and authority.
2. Create the next numbered file under `docs/03-architecture/decisions/0001-<decision>.md` (ADR) or `docs/03-architecture/integrations/0001-<integration>.md` (integration) covering context, drivers, knockouts, simplest baseline vs alternatives, evidence/confidence, user decision, consequences, operational/security/supply-chain baseline, spike outcome (if any), and revisit trigger.
3. Validate knockouts, proportionality, and structural checklist; update affected architecture views via `architecture-definition` only if changed; stop before implementation.

## Output Contract

Respond concisely without a separate skill-use header: state the ADR or integration record path/number, traced drivers, simplest baseline and alternatives considered, user decision/trade-offs/revisit trigger, spike outcome if any, validation run, and one next permitted action.

## References

- `~/.pi/agent/skills/project-documentation/references/document-contract.md`
- `~/.pi/agent/skills/project-documentation/references/owners/architecture-definition.md`
- `~/.pi/agent/skills/tdd/SKILL.md` (if an approved spike changes code)
- `~/.pi/agent/skills/anti-overengineering/SKILL.md`
