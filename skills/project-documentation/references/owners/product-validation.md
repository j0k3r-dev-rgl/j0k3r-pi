---
name: product-validation
description: "define and record evidence-based product validation plans and decisions. Use when creating startup measurement plans, bounded experiments, success signals, guardrails, observed evidence, or explicit persevere, iterate, pivot, pause, and stop decisions as numbered modular Markdown."
license: Apache-2.0
metadata:
  author: j0k3r
  version: "1.5"
---

# Product Validation

## Activation Contract

Owns `docs/05-validation/` (measurement plans, bounded experiments, learning decisions, and canonical `CR-####` records). Use when observation informs a named user decision for an approved discovery hypothesis or product outcome/increment/release. Never invent post-hoc thresholds, collect unauthorized personal data, build speculative analytics platforms, or silently rewrite upstream docs. Follow `references/document-contract.md` and `anti-overengineering`.

## Hard Rules

- Start from one approved discovery opportunity/assumption/test hypothesis (testing approval only—does not promote to product intent) or approved product hypothesis/outcome plus the named decision it informs. Ask the user before selecting metrics, cohorts, baselines, thresholds, guardrails, observation periods, or learning decisions.
- **Predeclare criteria** (supporting, weakening, invalidating, and guardrail-breach conditions) before observation—never move thresholds after seeing results.
- Match evidence to the claim (behavior for value, usability observation for usability, commitment/payment for WTP, technical measurement for performance/reliability); keep qualitative samples distinct from population statistics; never treat sign-ups, views, compliments, velocity, or coverage alone as proof of sustained value.
- **Metrics**: Every metric records stable ID, definition, owner, decision, cohort, collection/analysis method, baseline (or unknown), threshold, observation period, review moment, guardrail, and retirement condition.
- **Comparative causal-effect claims only**: require comparator/control, eligibility/assignment, primary metric, sample/duration rationale, analysis method, and stopping rule (omit for qualitative/observational validation).
- **Privacy & ethics**: Require approved purpose + applicable lawful/consent, minimization, access, retention, deletion, and redaction bounds before personal-data collection. Material privacy harm or guardrail breach invalidates/weakens evidence, routes learning decision to `ITERATE | PAUSE | STOP`, opens a `CR-####` when approved content is challenged, and blocks closing as successful while unresolved.
- **Traceability & `verify.md` promotion**: Conformance validation must link canonical requirement/acceptance IDs; pre-requirement validation traces to discovery/product IDs. Promote `verify.md` only for named durable decisions (link exact row + `MINI-###` + canonical IDs; never copy full artifact).
- **Material Change Requests (`CR-####`)**: Follow the exact deterministic lifecycle in `references/document-contract.md` (`OPEN | REVIEWING` + `PENDING_TARGET_REVIEW` → target owner semantic disposition `ACCEPTED | DECLINED | DEFERRED | NEEDS_MORE_EVIDENCE` → replace pending disposition → close `CLOSED` after impact review; Validation never edits upstream docs directly).

## Decision Gates

Resolve before writing: approved hypothesis/outcome + trace IDs (incl. req/AC IDs for conformance), decision & owner, signals/thresholds/guardrails/cohort/period, privacy/ethical bounds, confounders/limitations, causal-effect fields (only when claiming causality), and cost/time cap. Stop when no decision could change, thresholds are post-hoc, or data/contact/spending lacks approval.

## Execution Steps

1. Identify the hypothesis/outcome, trace links, and decision owner; ask one grouped questionnaire for criteria, guardrails, cohort, privacy bounds, and authority.
2. Create only required files under `docs/05-validation/`:
   - `00-measurement-plan.md` (concise metric registry)
   - `01-experiments/0001-<experiment>.md` (full provenance per `document-contract.md`, predeclared criteria, result, linked decision ID)
   - `02-decisions/0001-<learning-decision>.md` (`PERSEVERE | ITERATE | PIVOT | PAUSE | STOP` + affected trace links + `CR-####` IDs)
   - `03-change-requests/0001-<target-and-change>.md` (single canonical `CR-####` lifecycle record)
3. Route `CR-####` to target owners, retire obsolete metrics/experiments, run the shared structural validation checklist, and state one next action.

## Output Contract

Respond concisely without a separate skill-use header: state the validation document(s) created or updated under `docs/05-validation/`, linked hypothesis/IDs, predeclared criteria and evidence/limitations, user-approved outcome (`PERSEVERE | ITERATE | PIVOT | PAUSE | STOP`), any `CR-####` records routed, validation run, and one next permitted action.

## References

- `~/.pi/agent/skills/project-documentation/references/document-contract.md`
- `~/.pi/agent/skills/anti-overengineering/SKILL.md`
