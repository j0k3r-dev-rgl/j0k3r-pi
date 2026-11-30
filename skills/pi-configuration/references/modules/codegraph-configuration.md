---
name: codegraph-configuration
description: "configure and troubleshoot the Pi CodeGraph extension opt-in (.pi/extensions.json), CLI readiness, and confirmation-gated .codegraph/ index management."
license: Apache-2.0
metadata:
  author: j0k3r
  version: "1.0"
---

# CodeGraph Configuration

## Activation Contract

Internal reference module selected by `pi-configuration`, not a standalone skill.

Use this module when enabling, verifying, or troubleshooting `codegraph` extension registration, `.pi/extensions.json` opt-in, `codegraph` CLI readiness, or `.codegraph/` index lifecycle expectations. Do not use it for ordinary code exploration or implementation under `extensions/codegraph/**`.

## Hard Rules

- `codegraph` is globally discovered and enabled per trusted workspace via `"codegraph": true` in `<project-cwd>/.pi/extensions.json` (or ephemeral `Open full`; disabled in `Open minimal`).
- The extension requires the external `codegraph` CLI installed on `PATH`; it starts no daemon, watcher, or timer and reads no credentials.
- Index lifecycle mutations (`init`, `reindex`, `unlock`, `uninit`) belong exclusively to `codegraph_manage`, which requires interactive Pi TUI confirmation and returns `BLOCKED` in subagents/non-TUI sessions. Never bypass `codegraph_manage` via `bash`.
- `codegraph_sync` only refreshes an already-initialized `.codegraph/` index and never initializes one. Keep `codegraph_sync` out of strictly read-only or concurrent parallel subagents (`00-discovery`, `01-planning`, `02-test-author`, `03-verify`, `deep-researcher`).
- After editing `.pi/extensions.json`, tell the user to `/reload` before verifying tools with `codegraph_status`.

## Execution Steps

1. Check `<project-cwd>/.pi/extensions.json` for `"codegraph": true` and confirm whether `codegraph` CLI is available on `PATH` when troubleshooting readiness.
2. If authorized to edit `.pi/extensions.json`, preserve unrelated keys and validate JSON syntax.
3. Recommend `/reload`, then `codegraph_status` to check index readiness (and interactive `codegraph_manage` only if the user explicitly wants to initialize/reindex).

## Output Contract

Respond concisely without a separate module header: state `.pi/extensions.json` opt-in status, CLI/index readiness notes, validation run, and `/reload` note.

## References

- `extensions/codegraph/README.md` — tools, confirmation gate, CLI lifecycle, and activation.
