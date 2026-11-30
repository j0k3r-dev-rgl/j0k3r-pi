# Numbered Modular Documentation Contract

Governs durable lifecycle Markdown under `docs/`. Defines structure, ownership, traceability, and validation—not product or technical choices.

## Shared Owner Rules (Applies to Every Owner Module)

- Consume the `project-documentation` routing decision and load `anti-overengineering` whenever active; do not expand unrelated lifecycle owners.
- Describe **one coherent product/application** across Discovery, Product, Requirements, Architecture, and Validation—never split official product docs into development phases/stages. Clarify any user `phase`/`stage`/`etapa` term: current app part → normal product/req/arch docs; deferred idea → exclusion/future extension/`Later`; delivery slice → `delivery-planning` only.
- Reuse approved language, decision owners, scope, evidence IDs, and metadata unless absent, stale, or contradicted.
- Separate `Confirmed Evidence`, `Supported Evidence`, `Inferences`, `Assumptions`, and `Unknowns`; never promote assumptions or `AS_IS` observations to `TO_BE` decisions silently.
- Create only the group/file needed for the current approved decision—never scaffold empty trees or speculative future docs.
- Documentation defines and traces decisions; code implementation still routes separately through Direct Orchestrator or Planned Workflow.

## Approved Directory Map

```text
docs/
├── 00-discovery/       (00-opportunity.md, 01-users-and-stakeholders.md, 02-evidence/, 03-assumptions/, 04-product-direction.md, 05-existing-project/)
├── 01-product/         (00-product-vision.md, 01-success-metrics.md, 02-mvp-hypothesis.md, 03-scope.md, 04-user-journeys/, 05-capabilities/)
├── 02-requirements/    (00-requirements-index.md, 01-functional/, 02-quality/, 03-constraints/)
├── 03-architecture/    (00-architecture-drivers.md, 01-system-context.md, 02-system-boundaries.md, 03-data-and-trust-boundaries.md, 04-deployment-view.md, decisions/, integrations/)
├── 04-delivery/        (00-delivery-model.md, 01-roadmap.md, 02-definition-of-done.md, 03-increments/, 04-sprints/)
└── 05-validation/      (00-measurement-plan.md, 01-experiments/, 02-decisions/, 03-change-requests/)
```

## Numbering, IDs & Boundaries

- Two-digit fixed group prefixes; creation-order `00-`/`01-` for ordered docs; four-digit `0001-` for repeatable records; lowercase English kebab-case paths (prose in user-chosen language). Never renumber or reuse retired IDs.
- Unique immutable uppercase IDs (`DISC-OPPORTUNITY`, `REQ-0001`, `ADR-0001`, `EXP-0001`, `CR-0001`). Qualify child IDs (`REQ-0001:AC-01`). Cross-references use `<canonical-path>#<stable-id>`.
- Split a document only for independent owners, approval/supersession, evidence/risk, or reviewability—never arbitrary line counts. Link instead of duplicating across owners.

## Required Metadata & Context Sections

Every durable doc starts with:

```markdown
## Document Status
- ID: <globally unique stable identifier>
- Status: DRAFT | READY | APPROVED | SUPERSEDED | BLOCKED
- Decision owner: <user or role> | UNASSIGNED
- Language: <approved language>
- Supersedes: None | <canonical-path>#<document-ID>
- Blockers: None | <specific blockers>
```

`APPROVED` requires explicit user approval of current content; `READY` means ready for review. Include applicable context sections only: `Purpose`, `Inputs and Trace Links`, `Confirmed Evidence`, `Supported Evidence`, `Inferences`, `Assumptions`, `Unknowns`, `Decisions`, `Scope`, `Exclusions`, `Risks`, `Questions Requiring a Decision`, `Next Permitted Action`.

## Canonical Ownership & Evolution Trace

- **Discovery** (`00-discovery/`): problem evidence and assumptions; **Existing Project Onboarding** (`00-discovery/05-existing-project/`): snapshot-bound `AS_IS` evidence & gap map.
- **Product** (`01-product/`): vision, outcomes, success/guardrail *intent* (links operational metric IDs owned by Validation), MVP, scope, journeys, capabilities.
- **Requirements** (`02-requirements/`): verifiable functional/quality requirements, constraints, acceptance criteria.
- **Architecture** (`03-architecture/00..04`): drivers, context, responsibility/data/trust boundaries, deployment view.
- **Technical Decisions** (`03-architecture/decisions/`, `integrations/`): ADRs, technology/dependency selections, integrations.
- **Delivery** (`04-delivery/`): delivery model, roadmap (`Now`/`Next`/`Later`), DoD, increments, sprints (with Git commit trace recommendation; never automatic commit/push).
- **Validation** (`05-validation/`): operational metrics, cohorts, baselines, thresholds, experiments, learning decisions, and `CR-####` lifecycle.

Post-base proposals are classified first as current-scope refinement, product extension, changed decision, future improvement, or out of scope, then updated in the owning doc with trace links to original IDs (never a silent history rewrite).

## Evidence Provenance & Material Change Requests (`CR-####`)

- Every durable evidence record includes: source/method, date/period, cohort/context, exact locator, limitations/confounders, confidence rationale, freshness (`CURRENT | STALE | SUPERSEDED | UNVERIFIABLE | CONFLICT`), and sensitivity/redaction status. Never persist raw secrets or regulated/personal values—store sanitized summaries + opaque references.
- `AS_IS` promotes to `TO_BE` only via `AS_IS evidence ID → user decision ID → TO_BE canonical artifact ID`.
- When evidence materially challenges approved content, `product-validation` owns the single canonical `CR-####` under `docs/05-validation/03-change-requests/`:
  1. Validation opens (`status: OPEN | REVIEWING`, `disposition: PENDING_TARGET_REVIEW`) and routes to target owner.
  2. Target owner returns semantic `disposition: ACCEPTED | DECLINED | DEFERRED | NEEDS_MORE_EVIDENCE` + rationale (never closes the CR).
  3. Validation replaces pending disposition; `status: APPROVED` tracks lifecycle processing and must never be inferred without an `ACCEPTED` disposition.
  4. Target owner applies accepted change only after approval; Validation closes (`CLOSED`) with impact-review evidence.

## Workflow Trace Bridge, Verification Promotion & Change Impact

- Durable `docs/` IDs (`<canonical-path>#<stable-id>`) and change-local `openspec/changes/<slug>/` IDs (`MINI-###`) are separate namespaces. Plan items cite `Canonical sources` using exact `<canonical-path>#<stable-id>` (or `None — change-local contract`).
- Promote `verify.md` into `docs/05-validation/` only when it informs a named product, learning, conformance, quality, or release decision (link exact `verify.md` row + `MINI-###` + canonical req/AC IDs; never copy the full artifact).
- On semantic change: trace descendants, mark only materially affected ones `BLOCKED`/needs review, preserve unaffected approvals. Never reuse `STALE | SUPERSEDED | UNVERIFIABLE | CONFLICT` evidence as current support.

## Structural Validation Checklist

Verify before reporting completion (marking inapplicable items `NOT_APPLICABLE` with reason): valid owner path/numbering/kebab-case; unique resolvable `<path>#<ID>` links; consistent `Document Status`; complete evidence provenance and zero raw secrets; no cross-owner duplication or phase labels in official product/req/arch/validation docs; post-base changes linked to originals; delivery increments/sprints include focused-question/confirmation evidence and Git trace status; no speculative placeholders; one concrete `Next Permitted Action` (or `None`).
