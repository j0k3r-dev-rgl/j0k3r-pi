---
name: product-definition
description: "define a startup product vision, measurable outcomes, MVP hypothesis, explicit scope, user journeys, and small functional capabilities after sufficient problem evidence exists. Use when the user asks to define the product, define the MVP, set MVP scope, clarify product scope, specify success outcomes, or map user journeys; do not use while the underlying problem or users remain unvalidated."
license: Apache-2.0
metadata:
  author: j0k3r
  version: "1.3"
---

# Product Definition

## Activation Contract

Owns `docs/01-product/`. Use after discovery provides sufficient evidence (or the user explicitly accepts the starting premise/uncertainty) to define vision, outcomes, MVP hypothesis, scope, journeys, and capabilities. Never conduct customer research, write detailed requirements, design architecture/stack, plan sprints, or implement code here; emit a `CR-####` instead of rewriting discovery evidence. Follow `references/document-contract.md` and `anti-overengineering`.

## Hard Rules

- Ask the user before selecting vision, business outcome, success intent, MVP type/hypothesis, included capabilities, exclusions, journeys, or priorities. Recommend the smallest supported slice with trade-offs; the user decides.
- Define MVP as the smallest credible experience testing an explicit hypothesis or safely delivering the core outcome; keep experiment prototypes, pilots, and operational releases distinct.
- Every included capability must trace to an approved hypothesis, core outcome, measurement need, or mandatory constraint; keep explicit exclusions beside scope.
- **Metric ownership split**: `01-success-metrics.md` owns qualitative outcome/success/guardrail *intent* and decision rules; `product-validation` owns operational metric definitions, cohorts, baselines, thresholds, and results (link their IDs instead of redefining). Predeclare decision rules before execution.
- Model journeys and capabilities as small vertical user behaviors (never frontend/backend/DB layers or development phases). Split only for independent review/risk/delivery. Keep stack/API/architecture details out.

## Decision Gates

Resolve before creating docs: approved discovery baseline, language, vision/user/business outcomes, MVP type (prototype/experiment/pilot/release), critical hypothesis + predeclared decision rule, scope/exclusions/constraints/cost-time cap, essential journeys/capabilities, phase-term disposition, and decision owner. Stop if discovery evidence is insufficient, capabilities lack value linkage, or the decision belongs downstream.

## Execution Steps

1. State the product decision and minimum approved discovery inputs; ask one concise grouped questionnaire for unresolved choices.
2. Create only required files under `docs/01-product/`:
   - `00-product-vision.md` (audience, problem link, desired state, outcome, strategic choices, non-goals)
   - `01-success-metrics.md` (qualitative outcome/success/guardrail intent + links to Validation metric IDs)
   - `02-mvp-hypothesis.md` (audience, hypothesis, MVP type, confidence, smallest credible experience, predeclared decision rule, caps)
   - `03-scope.md` (included capabilities, mandatory constraints, explicit exclusions, rationale, trade-offs)
   - `04-user-journeys/0001-<journey>.md`
   - `05-capabilities/0001-<capability>.md`
3. Verify zero technical design leakage, run the shared structural validation checklist, and propose the next owner.

## Output Contract

Respond concisely without a separate skill-use header: state the document(s) created or updated under `docs/01-product/`, MVP type/hypothesis/exclusions, resolved or open user decisions, validation run, and one next permitted action.

## References

- `~/.pi/agent/skills/project-documentation/references/document-contract.md`
- `~/.pi/agent/skills/anti-overengineering/SKILL.md`
