---
name: workflow-check-configuration
description: "configure and troubleshoot the Pi Workflow Check extension opt-in (.pi/extensions.json) and deferred tool exposure for workflow_check and workflow_record."
license: Apache-2.0
metadata:
  author: j0k3r
  version: "1.0"
---

# Workflow Check Configuration

## Activation Contract

Internal reference module selected by `pi-configuration`, not a standalone skill.

Use this module when enabling, verifying, or troubleshooting `workflow-check` registration (`workflow_check` and `workflow_record`). Do not use it for ordinary Planned Workflow execution (`work-workflow`) or extension implementation under `extensions/workflow-check/**`.

## Hard Rules

- `workflow-check` has no separate config file, credentials, network access, or timers. Enablement is controlled solely by Tools Manager: `"workflow-check": true` in `<project-cwd>/.pi/extensions.json` (for `Open Pi`), enabled ephemerally in `Open full`, disabled in `Open minimal`.
- Both tools register with `exposure: "deferred"` under the `workflow` namespace. In the orchestrator, discover them via `tool_search` or `codemode`; allowlisted workflow workers (`01-planning`, `02-apply`, `02-test-author`, `03-verify`) receive read-only `workflow_check` directly when the extension is enabled.
- Never add `workflow_record` to any subagent tool allowlist; receipt recording and atomic archive remain orchestrator-only.
- If a required tool is missing, check `.pi/extensions.json` and current session mode (`Open minimal` disables it) before assuming a broken extension. Never silently enable the extension without user authorization (`Configuration Lock`).
- After editing `.pi/extensions.json`, tell the user to `/reload` when safe.

## Execution Steps

1. Inspect `<project-cwd>/.pi/extensions.json` for `"workflow-check": true` (and confirm the session is not in `Open minimal`).
2. If authorized to enable/disable, read `.pi/extensions.json`, update only `"workflow-check"` preserving other keys, and validate JSON syntax.
3. Remind the user to `/reload` and explain deferred discovery (`tool_search`) if tools are not upfront in the main prompt.

## Output Contract

Respond concisely without a separate module header: state the config path, `"workflow-check"` opt-in status, deferred exposure behavior, validation run, and `/reload` note.

## References

- `extensions/workflow-check/README.md` — opt-in gate, tool ownership, phases, and limits.
- `skills/work-workflow/SKILL.md` — Planned Workflow usage of `workflow_check` and `workflow_record`.
