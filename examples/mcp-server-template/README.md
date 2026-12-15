# AXLint MCP Launch — server template

Zero-dependency Node 20+ MCP server (Streamable HTTP, JSON-RPC 2.0) with production hygiene built in:

- **Pinned upstream base URL** (`API_BASE_URL` env) — tool arguments can never redirect credentials to another host.
- **Server-side API key** (`API_KEY` env, sent as `Authorization: Bearer …` to the pinned host only).
- **Client auth** (optional `MCP_API_KEY` env → clients must send `Authorization: Bearer <MCP_API_KEY>`; otherwise 401 + `WWW-Authenticate`).
- **Per-IP rate limiting** (`RATE_LIMIT_RPM`, default 60/min → HTTP 429 + `Retry-After`).
- **Argument validation** against each tool's `inputSchema` before any upstream call.
- **Read-only tools** with `readOnlyHint`/`idempotentHint` annotations and outcome-based descriptions.
- `GET /health` for uptime checks.

## Run locally

```bash
cp .env.example .env    # fill API_BASE_URL + API_KEY
MCP_API_KEY=test-key PORT=8787 node server.mjs
# in another shell
curl -s localhost:8787/health
curl -s -X POST localhost:8787/mcp -H 'Authorization: Bearer test-key' -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## Test

```bash
node test.mjs          # spins up the server on an ephemeral port and runs the protocol tests
```

## Deploy

| Target | How |
|---|---|
| Cloudflare Workers | port `server.mjs` + `tools.mjs` to a Worker `fetch` handler (or run behind `cloudflared`), set env vars as secrets, route `mcp.<domain>/mcp` |
| Vercel / Netlify | deploy as a Node serverless function handling `/mcp` (JSON-RPC POST), set env vars |
| Fly.io / Railway / Render / VPS | `docker build -t mcp . && docker run -p 8787:8787 --env-file .env mcp` behind TLS |

## Go live checklist

1. Replace the example tools in `tools.mjs` with the client's real API operations (≤8, read-only first; validate every path/query param).
2. Set `API_BASE_URL`, `API_KEY`, `MCP_API_KEY` in the host's secret manager.
3. Point `mcp.<domain>` (or a path like `api.<domain>/mcp`) at the deployment; verify TLS + `POST /mcp` initialize.
4. Publish `/.well-known/mcp.json` and `/.well-known/mcp/server-card.json` on the main domain (examples in `well-known/`).
5. Add an `/agents` docs page + `llms.txt` section (endpoint, auth, example prompts).
6. Submit to directories: Official MCP Registry (namespace = GitHub login or DNS proof), Glama, mcp.so, mcpservers.org, mcp.directory, MCP Market, awesome lists (see `business/delivery/playbook.md`).
