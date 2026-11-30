# Tools & Extensions Manager (`tools-manager`)

## Overview

`tools-manager` is a global interactive Pi extension providing:
- A **Session Launcher** modal shown on TUI `startup` and manual `/new` (also accessible via `/launcher`) with 4 actions: `Open Pi` (persisted `.pi/extensions.json`), `Open minimal` (ephemeral session mode: core + memory/subagents + `websearch`), `Open full` (ephemeral session mode: all 11 opt-in extensions enabled in `deferred` exposure), and `Edit extensions`.
- A centered TUI opt-in modal (`/extension`, `/tools-manager`, or `Alt+E`) to manage project-local opt-in extensions stored in `<project-cwd>/.pi/extensions.json`.

It requires interactive TUI mode (`ctx.mode === "tui"`); in non-TUI modes it skips the launcher and warns on manual invocation without opening the modal.

## Controls & Commands

- **Commands:** `/launcher`, `/extension`, `/tools-manager`, and internal reload bridge `/tools-manager-reload`.
- **Shortcut:** `Alt+E` (opens the extensions editor modal)
- **Launcher controls:** `1`–`4` shortcuts, `↑`/`↓` or `j`/`k` (navigate), `Enter`/`Space` (confirm), `Esc`/`q` (default to `Open Pi`), left-click. Automatically skipped on `/reload`, `/resume`, `/fork`, non-TUI/subagent sessions, `PI_TOOLS_MANAGER_SKIP_LAUNCHER=1`, and automatic `orchestrator-supervisor` handovers.
- **Extensions modal controls:** `↑`/`↓` or `j`/`k` (navigate), `Space`/`Enter` (toggle), `s`/`S` (save), `q`/`Esc` (cancel/close), `Tab`/`Shift+Tab` (cycle), left-click (select/toggle/actions), with ANSI-aware wrapping on narrow viewports.

## Supported Opt-In Extensions

The manager supports toggling 11 workspace extensions (all specialized tool sets use `exposure: "deferred"` with namespaces so enabled tools stay at 0 upfront tokens in the main session until loaded via `tool_search`, invoked via `codemode`, or allowlisted by a subagent):
1. `browser-screenshot`: Browser CDP, tabs & screenshots
2. `youtube-research`: YouTube search & transcripts
3. `api-tools`: REST, GraphQL & Swagger tools
4. `workspace-services`: Service runner & process manager
5. `utils`: System screenshot & audio tools
6. `context7`: Context7 documentation & tools
7. `websearch`: Web search tools
8. `pdf-review`: PDF inspection & text review
9. `codegraph`: CodeGraph semantic exploration & index management
10. `skill-registry`: Skill routing & registry generator
11. `workflow-check`: Planned Workflow gates, snapshots & archive

## Ephemeral Session Modes vs. Persistence

- **`Open Pi`** and **`Edit extensions`** use and persist `<project-cwd>/.pi/extensions.json` as `Record<string, boolean>`, strictly preserving unrelated/foreign keys.
- **`Open minimal`** and **`Open full`** set the in-process environment variable `PI_TOOLS_MANAGER_SESSION_MODE` (`"minimal"` or `"full"`) for the current session only, show a footer status badge (`mode: minimal (session)` / `mode: full (session)`), and trigger a safe reload **without modifying `.pi/extensions.json`**. Saving in `Edit extensions` or picking `Open Pi` clears the ephemeral mode.

## Safe Deferred Reload Guard

When configuration is saved, `tools-manager` checks whether an immediate session reload is safe:
1. It queries `supervisor:reload-guard:v1` on Pi's shared `EventBus` (`pi.events`). If an active supervisor reports in-flight mutating effects or active subagents, reload is deferred.
2. It queries the subagent history store (`subagents-history.sqlite`, resolved via `PI_SUBAGENTS_HISTORY_DB_PATH`, `PI_SUBAGENTS_HISTORY_HOME`, or `XDG_DATA_HOME`) for any tasks in `'queued' | 'running' | 'stopping'` status for the current directory.
3. If active background workers or unsettled supervisor effects exist, `.pi/extensions.json` remains saved on disk and reload is deferred with a clear TUI notification until active workers finish, preventing unexpected task cancellation via `session_shutdown(reason: "reload")`.

## Validation

```bash
node --test extensions/tools-manager/test/modal.test.ts
```
