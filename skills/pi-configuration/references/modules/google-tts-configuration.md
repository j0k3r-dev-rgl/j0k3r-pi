---
name: google-tts-configuration
description: "configure Gemini TTS (google-tts) opt-in in .pi/extensions.json, global /tts config preferences (google-tts/settings.json), private Vertex AI credentials (.env), and SSH remote PulseAudio/PipeWire forwarding."
license: Apache-2.0
metadata:
  author: j0k3r
  version: "1.0"
---

# Google / Gemini TTS Configuration

## Activation Contract

Internal reference module selected by `pi-configuration`, not a standalone skill.

Use this module when configuring, enabling, or troubleshooting `google-tts`: `.pi/extensions.json` opt-in, `/tts config` global preferences (`~/.pi/agent/google-tts/settings.json`), Vertex AI service-account credentials (`extensions/google-tts/.env` or `GOOGLE_TTS_CREDENTIALS_PATH`), `ffplay` playback, or remote SSH audio forwarding. Do not use it for extension code changes under `extensions/google-tts/**`.

## Hard Rules

- `google-tts` is disabled by default. Enable per trusted project via `"google-tts": true` in `<project-cwd>/.pi/extensions.json` (`/extension` / `Alt+E`, or ephemeral `Open full`; disabled in `Open minimal`). It runs only in the interactive orchestrator TUI (never subagents, RPC, JSON, or print mode) and registers no model tools.
- Global playback preferences (`enabled`, `autoRead`, `model`, `voice`, `style`, `speed`, `location`, char limit, output devices) are managed via `/tts config` (or `/tts on|off|model|voice|speed|style`) and persisted in `<Pi agent dir>/google-tts/settings.json` (`0600`, no credentials).
- Credentials require a Google Cloud Vertex AI service-account JSON stored **outside** any repository (`chmod 600`), referenced via `GOOGLE_TTS_CREDENTIALS_PATH` in the process environment or in the gitignored `extensions/google-tts/.env` (`chmod 600`, copied from `.env.example`). Never commit, print, echo, or store real credential paths, keys, or JSON contents in tracked files, docs, or chat.
- `GOOGLE_TTS_CREDENTIALS_PATH` does not expand `~` or `$HOME`; use an absolute path. After switching service accounts/projects, run `/reload` to clear the cached auth token.
- Playback requires `ffplay` and an audio output. For remote Linux SSH/Herdr setups, audio listeners must bind strictly to loopback (`127.0.0.1:4713` on receiving PC forwarded via SSH `RemoteForward 127.0.0.1:14713 127.0.0.1:4713`); never recommend binding `0.0.0.0`.
- Remember that generating audio calls Google Vertex AI and may consume credits (`autoRead` defaults to `false`).

## Execution Steps

1. Identify which layer is in scope: project opt-in (`.pi/extensions.json`), preferences (`/tts config` / `google-tts/settings.json`), credentials setup (`extensions/google-tts/.env`), or remote audio forwarding.
2. Never inspect or display real service-account JSON or raw `.env` secret values; confirm existence/permissions safely only when needed.
3. For `.pi/extensions.json` edits, preserve unrelated keys and validate JSON syntax.
4. State whether `/reload` (for opt-in or credential switches) or process restart (for inherited `PULSE_SERVER` / `SDL_AUDIODRIVER` env vars) is required.

## Output Contract

Respond concisely without a separate module header: state the configuration layer/path handled, secret-handling confirmation, validation run, and reload/restart requirement.

## References

- `extensions/google-tts/README.md` — commands, `/tts config`, credentials security rules, and Linux SSH/Herdr remote audio setup.
