---
name: skill-registry-configuration
description: "configure the Pi Skill Registry extension for project skill routing. Use when enabling skill-registry in .pi/extensions.json or legacy .pi/skill-registry.config.json, generating registry outputs, checking cache freshness, or validating safe skill routing."
license: Apache-2.0
metadata:
  author: j0k3r
  version: "1.1"
---

# Skill Registry Configuration

## Activation Contract

Use this module only when the user asks how to configure Pi Skill Registry for a project or when editing/reviewing `.pi/extensions.json` (`"skill-registry"`) or legacy `.pi/skill-registry.config.json`. Cover opt-in enablement and generated-cache expectations as configuration topics only.

Do not read this module for ordinary skill routing, registry generation/resolution usage, generated `.pi/skill-registry.json` / `.pi/skill-registry.md` cache edits, extension implementation work, or editing this module file; those are not configuration questions.

## Hard Rules

- Primary opt-in gate: `"skill-registry": true` in `<project-cwd>/.pi/extensions.json` (managed via `/extension` / `tools-manager`, enabled ephemerally in `Open full`, disabled in `Open minimal`).
- Legacy fallback: `<project-cwd>/.pi/skill-registry.config.json` with `{"enabled": true}` still enables the extension when `.pi/extensions.json` does not set `"skill-registry"`.
- Default is disabled (`false`) unless the project explicitly opts in through one of those gates (or ephemeral `Open full`).
- Generated `.pi/skill-registry.json` and `.pi/skill-registry.md` are derived cache outputs, not source configuration. Ordinary routing (`skill_registry_resolve`) works live in memory even when the cache is missing or stale.
- Do not store secrets, tokens, or unrelated project state in `.pi/extensions.json` or `.pi/skill-registry.config.json`.
- After changing opt-in configuration, tell the user to `/reload` or restart Pi before relying on the new behavior.
- Use English for reusable configuration examples and skill content.

Recommended project opt-in (`.pi/extensions.json`):

```json
{
  "skill-registry": true
}
```

Legacy fallback (`.pi/skill-registry.config.json`, preserve if already in use):

```json
{
  "enabled": true
}
```

## Decision Gates

- If the user wants the registry active in the project, confirm opt-in via `.pi/extensions.json` (`"skill-registry": true`) or `/extension` rather than creating a new legacy `.pi/skill-registry.config.json` file unless explicitly requested.
- If the user expects registry tools but the config is missing or invalid, explain the `.pi/extensions.json` + legacy fallback opt-in gates and deferred tool discovery (`tool_search`) before debugging generated artifacts.
- If the user asks to change skills and generated routing behavior together, also consider `skill-authoring`.

## Execution Steps

1. Identify the target project cwd and check `.pi/extensions.json` first, then legacy `.pi/skill-registry.config.json`.
2. Read the existing config before editing and preserve all unrelated keys.
3. Update `"skill-registry"` in `.pi/extensions.json` (preferred) or `enabled` in `.pi/skill-registry.config.json` according to approved behavior.
4. Validate JSON syntax after edits.
5. Tell the user to `/reload` or restart Pi.
6. If generated outputs are inspected, treat `.pi/skill-registry.json` and `.pi/skill-registry.md` as cache/index artifacts only, not configuration.

## Output Contract

Respond concisely without a separate module header: state the target config path, effective opt-in state (`.pi/extensions.json` vs legacy fallback), validation run, `/reload` requirement, and any open decisions.

## References

- `.pi/extensions.json` — primary project extension opt-in configuration.
- `.pi/skill-registry.config.json` — legacy fallback skill-registry configuration.
- `extensions/skill-registry/README.md` — Skill Registry configuration and generated-cache behavior.
- `extensions/skill-registry/src/config.ts` — config parsing and opt-in precedence.
