---
name: persistent-memory-configuration
description: "configure and troubleshoot Pi Persistent Memory activation, trusted .pi/memory.json project identity, ~/.memory/memories.db storage, and local E5 embeddings (BASE_URL_EMBEDING)."
license: Apache-2.0
metadata:
  author: j0k3r
  version: "1.0"
---

# Persistent Memory Configuration

## Activation Contract

Internal reference module selected by `pi-configuration`, not a standalone skill.

Use this module when configuring or troubleshooting `pi-persistent-memory`: activation lifecycle, project identity override (`.pi/memory.json`), SQLite storage (`~/.memory/memories.db`), or local E5 embeddings (`BASE_URL_EMBEDING`). Do not use it for ordinary memory recall/save operations or implementation under `extensions/pi-persistent-memory/**`.

## Hard Rules

- `pi-persistent-memory` is a global always-on extension controlled by Pi's native resource controls, **not** by `.pi/extensions.json`. Do not install a duplicate external memory package.
- Storage at `~/.memory/memories.db` (dir `0700`, file `0600`) initializes lazily on the first user message—never on load, startup, or `/reload`.
- Project identity resolution order: exact home directory → `["global"]`; trusted `<project-cwd>/.pi/memory.json` (must contain a valid non-empty project identity) → normalized Git remote → folder name fallback. Never edit `.pi/memory.json` without explicit authorization; changing project identity changes the memory scope key for that workspace.
- Semantic indexing/search connects to local E5 at `http://127.0.0.1:8000` (overridable via process environment variable `BASE_URL_EMBEDING`). When E5 is unavailable, saved text commits normally with `indexing_status: "pending"` and search falls back visibly to `fts5`.
- Never store secrets, tokens, or private credentials in `.pi/memory.json` or saved memories.
- After changing `.pi/memory.json` or process environment variables, tell the user to `/reload` or restart Pi.

## Execution Steps

1. Identify whether the question concerns activation, project scope identity (`.pi/memory.json`), database location, or E5 embeddings availability.
2. If editing `.pi/memory.json`, read existing content first, preserve valid structure, validate JSON syntax, and warn if changing the project key shifts scope away from existing memories.
3. Explain E5 fallback behavior (`fts5`) and `BASE_URL_EMBEDING` without probing external endpoints unnecessarily.
4. State whether `/reload` or Pi restart (for env vars) is required.

## Output Contract

Respond concisely without a separate module header: state the config/scope path inspected or changed, storage and E5 behavior, validation run, and reload/restart requirement.

## References

- `extensions/pi-persistent-memory/README.md` — activation, `.pi/memory.json`, SQLite schema, E5 client, and recovery.
