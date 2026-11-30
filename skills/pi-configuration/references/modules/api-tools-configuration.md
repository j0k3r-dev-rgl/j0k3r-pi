---
name: api-tools-configuration
description: "configure the Pi API Tools extension for project-local REST or GraphQL access. Use when enabling .pi/api.json, configuring localhost endpoints, logging in, persisting access tokens, setting token usage flags, inspecting API contracts, or safely reloading Pi after configuration changes."
license: Apache-2.0
metadata:
  author: j0k3r
  version: "1.1"
---

# API Tools Configuration

Field conventions:

- `category`: short grouping such as `base`, `transversal`, `workflow`, `quality`, `security`, or `runtime`.
- `domains`: stable domain tags used for routing.
- `paths`: configuration paths or docs that should route to this module.
- `keywords`: configuration-only phrases and field names that should route to this module.
- `phases`: keep empty for configuration-only skills so phase routing alone does not load it.
- `related`: configuration-adjacent skills only; do not add implementation or workflow skills for normal config help.
- `priority`: route similarly to other extension configuration skills.

## Activation Contract

Use this module only when the user asks how to configure, enable, troubleshoot, or explain the Pi API Tools Extension configuration, especially project-local `.pi/api.json`, localhost REST/GraphQL endpoints, login credentials, `access_token` persistence, `use_token` request behavior, or safe readiness checks.

Do not read this module for implementation work under `extensions/api-tools/**`, adding new API tools, changing runtime behavior, or broad workflow planning. Those are code/change tasks, not configuration-only help.

## Hard Rules

- API tools register only when both gates are met: `api-tools` is enabled in Tools Manager (`"api-tools": true` in `.pi/extensions.json` for `Open Pi`, enabled in `Open full`, disabled in `Open minimal`) and the workspace `.pi/api.json` contains JSON boolean `"enabled": true`. There is no global or parent lookup for `.pi/api.json`.
- Registered API tools are deferred in the orchestrator. Follow the discovery procedure in `AGENTS.md`; if `api_status` is not registered, check both gates rather than assuming an auth problem.
- `.pi/api.json` can contain credentials and must be ignored by Git. Recommend `.pi/api.json` in `.gitignore` and verify with `api_status` or `git check-ignore -v .pi/api.json` when needed.
- Never print or store real passwords, tokens, or private credentials in chat, docs, memories, commits, or examples.
- Use placeholders in examples. If inspecting a live config, report booleans such as `has_password` or token length/status, not raw values.
- For login-based auth, configure `auth.type: "login"`, `login_path`, `username`, `password`, and optional `access_token`. The `api_login` tool persists the backend response token into `auth.access_token`.
- The preferred persisted token field is `access_token`. The login response may provide either `access_token` or `token`; the extension persists either one as `auth.access_token`.
- For authenticated REST/GraphQL calls, set `use_token: true` or omit it. For public endpoints, set `use_token: false`.
- After changing `.pi/api.json` or extension config docs, tell the user to `/reload` or restart Pi before expecting tool registration/config changes to appear.

Recommended local development config:

```json
{
  "enabled": true,
  "url": "http://localhost",
  "port": 8080,
  "graphql_url": "http://localhost:8080/graphql",
  "graphql": {
    "enabled": true,
    "framework": "node"
  },
  "timeout_ms": 30000,
  "limits": {
    "max_response_bytes": 50000,
    "max_response_lines": 2000
  },
  "headers": {
    "x-project-client": "test"
  },
  "auth": {
    "type": "login",
    "login_path": "/auth/login",
    "username": "<username>",
    "password": "<password>",
    "access_token": ""
  }
}
```

Configuration field notes:

- `url`: REST base URL. `port`, when provided, is applied to REST requests.
- `graphql_url`: full GraphQL endpoint URL. The URL alone does not enable GraphQL; set `graphql.enabled: true` and `graphql.framework` to `"node"` or `"spring"`, matching the backend.
- `timeout_ms`: request timeout.
- `limits.max_response_bytes` and `limits.max_response_lines`: response bounding.
- `headers`: non-secret default request headers; secret-like headers are redacted in output.
- `auth.type`: supported values include `none`, `bearer`, `basic`, `api_key`, `headers`, and `login`; prefer `login` for automatic local token persistence.

## Decision Gates

- If the user asks to add or modify tool behavior, stop treating it as configuration-only and use the normal workflow triage/code-change process.
- If the backend login response uses a different token field than `access_token` or `token`, ask for the response shape before advising changes.
- If the user wants to test a live endpoint, confirm whether the endpoint is public (`use_token: false`) or private (`use_token: true`).
- If `api_auth_status` reports `unknown`, explain that the token may not be a JWT with `exp`; do not assume it is invalid.
- If `api_status` warns that `.pi/api.json` is tracked/unignored/unknown, prioritize fixing Git exposure before storing real credentials.

## Execution Steps

1. Identify whether the task is configuration help, readiness troubleshooting, or a code-change request.
2. If editing config, read existing `.pi/api.json` first and preserve unrelated fields.
3. Check the Tools Manager gate and `.pi/api.json` settings: `enabled: true`, local `url`/`port`, safe `limits`, and appropriate `auth`. For GraphQL, also check the endpoint and the `graphql` block.
4. Verify `.pi/api.json` is ignored before real credentials are stored.
5. Tell the user to `/reload` after config or extension changes.
6. Use `api_status` to confirm effective config without exposing secrets.
7. Use `api_login` only when `auth.type: "login"` is configured and the user wants the token persisted.
8. Use `api_auth_status` to inspect token validity/expiry when the token is JWT-like.
9. For GraphQL discovery, call `api_graphql` with `action: "discover"` to list root operations, then with `action: "detail"` and the returned `operation` (for example, `"Query.viewer"`) to inspect one contract. Use `action: "schema"` with `name` to inspect a named GraphQL type.

## Output Contract

Return:

- Configuration module applied: `api-tools-configuration`.
- Config path reviewed or changed.
- Enablement, endpoint, auth mode, and token-handling guidance.
- Secret handling confirmation.
- Readiness/status validation executed, or why it was not run.
- Required `/reload` or restart note.
- Any open decisions such as login response shape, public/private endpoint token usage, or Git ignore status.

## References

- `extensions/api-tools/README.md` — user-facing setup, tools, login, token, and GraphQL schema discovery guidance.
- `extensions/api-tools/src/config.ts` — exact `.pi/api.json` lookup, enablement, defaults, and auth parsing.
- `extensions/api-tools/src/client.ts` — REST/GraphQL request construction, login request, and token header behavior.
- `extensions/api-tools/src/tools.ts` — registered tools, `api_login`, `api_auth_status`, and GraphQL schema tool behavior.
- `extensions/api-tools/src/security.ts` — redaction, response limits, and token expiry inspection.
