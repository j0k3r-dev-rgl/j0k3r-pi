---
name: existing-project-onboarding
description: "onboard, inspect, and document an existing software project after explicit approval by reconstructing language-agnostic AS_IS evidence. Use when the user asks to scan an existing codebase, understand a legacy project, document existing code, document an existing project, or reconstruct its modular documentation baseline; ask for unknown intent and avoid unsupported documents."
license: Apache-2.0
metadata:
  author: j0k3r
  version: "1.5"
---

# Existing Project Onboarding

## Activation Contract

Principal-agent-only capability (never loaded by subagents and not an execution workflow) owning `docs/00-discovery/05-existing-project/`. Use when an existing codebase lacks a trustworthy modular documentation baseline and the user wants sanitized, snapshot-bound `AS_IS` reconstruction followed by user-approved `TO_BE` canonical docs. Do not use for greenfield apps, single features, or ordinary code reviews. Follow `references/document-contract.md` and `anti-overengineering`.

## Hard Rules

- **Explicit pre-scan authorization**: Before scanning or delegating, ensure exact scan goal, depth (`ORIENTATION` | `STANDARD` | `DEEP`), included/excluded paths, sensitive-data policy, optional sources (Git history, tests/commands, infra, generated files, external docs), research lanes, language, generation timing, and decision owners are authorized. If the user's concrete request already supplies all of them, begin without asking twice; otherwise ask only missing values. Never pick depth silently.
- **Hard exclusions & secrets**: Exclude secrets (`.env*`, private keys, certs, tokens) and generated/vendored/binary/build/coverage surfaces by default. Never persist raw sensitive values—record sanitized metadata/opaque locator and escalate safely on suspected exposure (blocking dependent work).
- **Technology agnostic**: Treat files, manifests, tests, and configs strictly as evidence; mark unverifiable behavior `UNKNOWN` rather than assuming absence.
- **Deterministic snapshot**: Acquire one reusable evidence snapshot (VCS rev/ref + dirty state, scope/depth, tools, exclusions). When no immutable VCS ref exists, compute a two-pass reproducible SHA-256 manifest over approved regular files (POSIX UTF-8 relative paths, rejecting symlinks/escapes/duplicates, `F<TAB><sha256><TAB><path>` sorted by UTF-8 bytes, LF-joined, `sha256:<aggregate>`); any capture mismatch or unreadable file marks freshness `UNVERIFIABLE`. Scope expansion requires renewed approval and a new snapshot ID (`SUPERSEDED` prior).
- **Monorepo / product boundary**: Map project units first (ID, type, paths, owner, deployability, product association). Each canonical baseline covers **one** approved product boundary—stop and ask if independent products collide in singleton docs.
- **Strict `AS_IS` vs `TO_BE` separation**: Classify every finding as `OBSERVED | DECLARED | INFERRED | UNKNOWN | CONFLICT | LEGACY`, with named completeness boundary (`COMPLETE | PARTIAL | UNKNOWN`) and freshness (`CURRENT | STALE | SUPERSEDED | UNVERIFIABLE | CONFLICT`). Code proves implementation, never product intent—promote only via `AS_IS evidence ID → user decision ID → TO_BE canonical artifact ID`.
- **Bounded parallel discovery lanes**: Principal delegates only needed read-only `00-discovery` lanes (e.g., structure/deps, observed behavior, tests/quality, architecture/data/integrations, delivery/ops; merge/omit for small repos). Each lane uses the 7 compact delegation fields, receives disjoint scope, shared snapshot ID, and its own `openspec/changes/<change-slug>/discovery-<topic>.md` + disjoint `EVID-###` range (or single `discovery.md`), and is explicitly prohibited from loading `existing-project-onboarding`, inferring intent, or writing canonical `docs/`.
- **Deterministic consolidation**: Sort records by `(snapshot_id, unit_id, canonical_locator, classification, lane_id)` before assigning IDs. Deduplicate only exact matches after Unicode NFC + ASCII whitespace (`\t\n\v\f\r `) trim/collapse (preserving case/punctuation/classification) and UTF-8 sorted exact locator sets; never paraphrase/merge incompatible claims—preserve as `CONFLICT`. Rerun only invalid/stale lanes.
- **Principal-only canonical generation**: Group user questions by area (simplest recommendation first) for unconfirmed intent, conflicts, partial behavior, unknown rationale (`OBSERVED` + rationale `UNKNOWN`, never fabricated ADR), or alternatives. Then the principal loads and applies only applicable owner modules in dependency order (`product-discovery` → `product-definition` → `requirements-definition` → `architecture-definition` → `technical-decisions` → `delivery-planning` → `product-validation`) using sanitized context packets without rescanning. Never modify project code, deps, data, or infra.

## Execution Steps

1. Collect only missing pre-scan authorization inputs; once approved, inspect minimal orientation surfaces to establish snapshot ID, project-unit map, and non-overlapping research lanes.
2. Delegate needed read-only `00-discovery` lanes concurrently; validate provenance/scope and consolidate deterministically (preserving `CONFLICT`s).
3. Create only applicable evidence catalog files under `docs/00-discovery/05-existing-project/`:
   `0001-scan-scope.md`, `0002-project-structure.md`, `0003-observed-capabilities.md`, `0004-observed-requirements.md`, `0005-observed-architecture.md`, `0006-technologies-and-dependencies.md`, `0007-integrations.md`, `0008-tests-and-quality.md` (incl. characterization-test need `REQUIRED | NOT_REQUIRED | BLOCKED | UNKNOWN`), `0009-delivery-and-operations.md`, `0010-incomplete-or-legacy-behavior.md`, `0011-conflicts-and-unknowns.md`, and `0012-documentation-gap-map.md` (`REQUIRED | NOT_APPLICABLE | BLOCKED | PENDING_REVIEW` + freshness per group).
4. Ask grouped user questions for unresolved `TO_BE` intent/conflicts/trade-offs; after approvals, generate only evidence-supported canonical docs via their owner modules in dependency order.
5. Produce final coverage matrix (`CREATED | NOT_APPLICABLE | BLOCKED | PENDING_REVIEW` + freshness) and run the shared structural validation checklist.

## Output Contract

Respond concisely without a separate skill-use header: summarize the approved scan boundary and snapshot ID, delegated research lanes, evidence catalog and canonical documents created or updated, coverage/freshness status, unresolved conflicts/unknowns/questions requiring user decision, validation run, and one next permitted action (or `None`).

## References

- `~/.pi/agent/skills/project-documentation/SKILL.md`
- `~/.pi/agent/skills/project-documentation/references/document-contract.md`
- `~/.pi/agent/skills/project-documentation/references/owners/startup-documentation.md`
- `~/.pi/agent/skills/anti-overengineering/SKILL.md`
- `~/.pi/agent/AGENTS.md`
