---
name: pi-configuration
description: "Use when the user asks to configure, enable, review, or troubleshoot Pi or extension configuration: Tools Manager (.pi/extensions.json), Workflow Check, CodeGraph, Persistent Memory, Google/Gemini TTS, API Tools, Context7, Skill Registry, Websearch, Workspace Services, Subagents global/project settings, orchestrator-supervisor model allocation and orchestrator fallback, reload/restart behavior, credentials, tokens, or local .pi config files. Routes to one internal module only; configuration topics are not separate skills."
license: Apache-2.0
metadata:
  author: j0k3r
  version: "1.4"
registry:
  category: "runtime"
  domains: "pi-configuration, extension-configuration, local-config, agent-config, subagents-configuration"
  paths: ".pi/extensions.json, .pi/memory.json, .pi/api.json, .pi/context7.json, .pi/skill-registry.config.json, .pi/workspace-services.json, websearch.json, ~/.pi/agent/websearch.json, .pi/subagents.json, subagents.json, ~/.pi/agent/subagents.json, google-tts/settings.json, ~/.pi/agent/google-tts/settings.json, extensions/google-tts/.env.example, .pi/agents/**/*.md, .pi/subagents/**/*.md, agents/**/*.md, subagents/**/*.md, ~/.pi/agent/agents/**/*.md, ~/.pi/agent/subagents/**/*.md"
  keywords: "configure pi, pi configuration, extension configuration, configure extension, tools manager, .pi/extensions.json, /extension, /launcher, workflow-check configuration, configure workflow-check, codegraph configuration, configure codegraph, persistent memory configuration, configure persistent memory, .pi/memory.json, E5 embeddings, google-tts configuration, configure google-tts, /tts config, gemini tts credentials, api tools configuration, .pi/api.json, context7 configuration, .pi/context7.json, skill registry configuration, .pi/skill-registry.config.json, websearch configuration, websearch.json, workspace services configuration, .pi/workspace-services.json, reload pi, restart pi after config, credentials config, token config, subagents configuration, configure subagents, subagent config, subagents.json, supervisor model allocation, orchestrator-supervisor configuration, orchestrator model fallback, global subagents config, project subagents config, tool allowlist configuration, continuation enablement, configurar subagents, configurar subagentes, configuracion subagents, configuración subagents, configuracion subagentes, configuración subagentes, configurar pi, configurar extension, configuracion de pi, configuracion de extension, configurar tts, configurar memoria, configurar codegraph, configurar workflow-check"
  related: "anti-overengineering"
  priority: 95
---

# Pi Configuration

## Activation Contract

Use this skill when the user asks to configure, enable, review, troubleshoot, or explain Pi runtime, extension, or project-local agent configuration.

This is the one lightweight configuration router. It selects exactly one internal configuration module for the current topic and then stops. It does not implement extension code, change tool behavior, run broad workflow planning, or load every configuration topic.

Prefer exact config path ownership when a path is supplied. Prefer intent ownership when no path is supplied. Read only the selected internal module and mandatory guardrails needed for the task.

## Canonical Scope

This skill owns only:

- configuration intent classification;
- extension configuration module selection;
- safe handling boundaries for local config, reloads, generated state, and secrets; and
- avoiding configuration-topic fanout.

It does not own:

- implementation changes under extension source directories;
- ordinary use of configured tools;
- project application configuration unrelated to Pi; or
- secret creation, disclosure, or persistence.

## Hard Rules

- Load and follow `anti-overengineering` whenever this skill is active.
- Select one current configuration module. Do not load every configuration module.
- Treat files under `references/modules/` as internal reference modules, not skills.
- Do not print, store, commit, or memorize real secrets, tokens, passwords, private keys, `.env` contents, or credential material.
- Preserve unrelated config keys when editing JSON.
- After changing Pi or extension configuration, tell the user when `/reload` or restart is required before behavior changes take effect.
- If the request changes extension implementation, tool contracts, generated artifacts, or application source, stop configuration routing and use the normal software-change workflow.
- Generated runtime/cache outputs are not source configuration; do not hand-edit them unless the selected module explicitly says it is safe.

## Routing Table

| User intent or path | Internal module to read next |
|---|---|
| Workspace extension toggles, `.pi/extensions.json`, `/extension`, `/launcher`, `Open Pi` / `Open minimal` / `Open full` | `references/modules/tools-manager-configuration.md` |
| Planned Workflow gates, `workflow_check` / `workflow_record` opt-in and deferred-tool activation | `references/modules/workflow-check-configuration.md` |
| CodeGraph opt-in, `.codegraph/` lifecycle (`codegraph_manage`), and CLI/readiness checks | `references/modules/codegraph-configuration.md` |
| Persistent Memory activation, `.pi/memory.json` project identity, `~/.memory/memories.db`, E5 embeddings (`BASE_URL_EMBEDING`) | `references/modules/persistent-memory-configuration.md` |
| Gemini TTS opt-in (`google-tts`), `/tts config`, `google-tts/settings.json`, Vertex AI credentials `.env`, remote audio forwarding | `references/modules/google-tts-configuration.md` |
| REST/GraphQL local API tools, `.pi/api.json`, login auth, persisted API token behavior | `references/modules/api-tools-configuration.md` |
| Context7 docs lookup config, cache/defaults, `.pi/context7.json`, `CONTEXT7_API_KEY` readiness | `references/modules/context7-configuration.md` |
| Skill Registry opt-in (`.pi/extensions.json` + legacy `.pi/skill-registry.config.json`), generated registry cache behavior | `references/modules/skill-registry-configuration.md` |
| Websearch providers, `websearch.json`, GitHub provider mode, search credentials/env vars | `references/modules/websearch-configuration.md` |
| Workspace Services, `.pi/workspace-services.json`, service commands, `env_file`, local service logs/state | `references/modules/workspace-services-configuration.md` |
| Subagents global/project configuration, `subagents.json`, definition allowlists, execution/continuation settings, supervisor model allocation, its global/project scope selection, and orchestrator fallback | `references/modules/subagents-configuration.md` |

## Execution Steps

1. Identify whether the task is Pi/extension configuration or an implementation/tool-usage request.
2. Match the request by explicit config path first, then by the routing table.
3. Read exactly one selected internal module plus `anti-overengineering` when not already loaded.
4. Apply only the selected module's configuration rules to the current path/topic.
5. Validate changed JSON or config structure with the narrowest safe check.
6. Mention reload/restart requirements and secret-handling status.
7. Regenerate the skill registry and run routing checks only when skill definitions or routing metadata changed.

## Output Contract

Respond concisely in the user's language without appending a separate skill-use header. State the config path inspected or changed, effective behavior, secret-handling boundary when relevant, validation run, whether `/reload` or restart is required, and any open user decision.

## References

- `references/modules/tools-manager-configuration.md` — `.pi/extensions.json` toggles and session launcher modes.
- `references/modules/workflow-check-configuration.md` — `workflow_check` / `workflow_record` opt-in and deferred loading.
- `references/modules/codegraph-configuration.md` — CodeGraph opt-in, CLI readiness, and confirmation-gated index operations.
- `references/modules/persistent-memory-configuration.md` — Persistent Memory activation, `.pi/memory.json`, and E5 endpoint.
- `references/modules/google-tts-configuration.md` — Gemini TTS opt-in, `/tts config`, private credentials, and remote audio.
- `references/modules/api-tools-configuration.md` — API Tools project-local REST/GraphQL config.
- `references/modules/context7-configuration.md` — Context7 lookup config.
- `references/modules/skill-registry-configuration.md` — Skill Registry opt-in config.
- `references/modules/websearch-configuration.md` — Websearch global provider config.
- `references/modules/workspace-services-configuration.md` — Workspace Services project config.
- `references/modules/subagents-configuration.md` — Subagents global/project cascade, definitions, supervisor scope selection and allocation, execution modes, and continuation.
- `~/.pi/agent/skills/anti-overengineering/SKILL.md` — mandatory scope control.
- `~/.pi/agent/AGENTS.md` — Pi workflow boundaries and skill loading policy.
