---
name: tools-manager-configuration
description: "configure workspace extension opt-ins in .pi/extensions.json and session launcher modes (/launcher, /extension, Alt+E, Open Pi, Open minimal, Open full)."
license: Apache-2.0
metadata:
  author: j0k3r
  version: "1.0"
---

# Tools Manager Configuration

## Activation Contract

Internal reference module selected by `pi-configuration`, not a standalone skill.

Use this module when the user asks to configure, enable, disable, or troubleshoot workspace extension toggles in `<project-cwd>/.pi/extensions.json`, the `/extension` / `/tools-manager` (`Alt+E`) modal, or `/launcher` session modes (`Open Pi`, `Open minimal`, `Open full`, `Edit extensions`).

Do not use this module for extension source implementation under `extensions/tools-manager/**`.

## Hard Rules

- Persisted opt-in configuration lives in `<project-cwd>/.pi/extensions.json` as `Record<string, boolean>`. Preserve all unrelated or foreign keys when editing.
- Supported opt-in keys (12): `browser-screenshot`, `youtube-research`, `api-tools`, `workspace-services`, `utils`, `context7`, `websearch`, `pdf-review`, `codegraph`, `skill-registry`, `workflow-check`, `google-tts`.
- `Open Pi` and `Edit extensions` read/write `.pi/extensions.json`. `Open minimal` (core + memory/subagents + `websearch`) and `Open full` (all opt-in extensions enabled) set ephemeral `PI_TOOLS_MANAGER_SESSION_MODE` for the current session only and **never** modify `.pi/extensions.json`.
- Always-on global extensions such as `pi-persistent-memory`, `subagents`, and `orchestrator-supervisor` are not toggled through `.pi/extensions.json`.
- Specialized opt-in tools register with `exposure: "deferred"` (0 upfront tokens in main; discovered via `tool_search`, `codemode`, or exact worker allowlists).
- Saving changes in `/extension` checks the reload guard (`supervisor:reload-guard:v1` and active subagent tasks); if workers are running, changes remain saved on disk and reload is safely deferred. When editing `.pi/extensions.json` directly, tell the user to run `/reload` when no subagents are active.
- Never store secrets or credentials in `.pi/extensions.json`.

## Execution Steps

1. Confirm whether the user wants a persistent project opt-in (`.pi/extensions.json`) or an ephemeral session mode (`/launcher` → `Open minimal` / `Open full`).
2. Read existing `.pi/extensions.json` before editing and preserve unrelated keys.
3. Toggle only the explicitly requested extension key(s) and validate JSON syntax.
4. Note any secondary per-extension config required (e.g., `.pi/api.json` for `api-tools`, credentials for `google-tts`, CLI for `codegraph`).
5. Tell the user to `/reload` (when safe, with no active background subagents) so tool registration updates.

## Output Contract

Respond concisely without a separate module header: state the config path, toggled keys and effective mode (`Open Pi` vs ephemeral), secondary requirements if any, validation run, and `/reload` note.

## References

- `extensions/tools-manager/README.md` — launcher modes, 12 opt-in extensions, shortcuts, and deferred reload guard.
