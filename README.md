# AXLint

**Lint any website or API for AI-agent readiness** — is your product discoverable, readable, structured and *callable* by AI agents like ChatGPT, Claude, Perplexity, Cursor and Copilot?

```bash
npx github:benmooo/axlint scan stripe.com
```

```
stripe.com — 51/100 (Grade C: Partially agent-ready)
  Discoverable   19/25
  Readable       14/25
  Structured     14/20
  Callable        4/30
  x [9] Live MCP endpoint responds: no JSON-RPC MCP endpoint at /mcp or /api/mcp
  x [8] Markdown content negotiation (Accept: text/markdown): returns text/html
  ...
```

## What it checks (25 checks, 4 layers)

| Layer | What it measures |
|---|---|
| **Discoverable** (25 pts) | Valid `/llms.txt` + `/llms-full.txt`, `robots.txt` AI-crawler policy (OAI-SearchBot, ChatGPT-User, ClaudeBot, Claude-User, PerplexityBot…), `Content-Signal`, sitemap |
| **Readable** (25 pts) | Server-rendered copy, `Accept: text/markdown` negotiation, `Vary: Accept`, docs reachable + docs `llms.txt`, not blocked by bot challenges |
| **Structured** (20 pts) | JSON-LD (`Organization`, `SoftwareApplication`, `FAQPage`…), title/meta, Open Graph, `/.well-known/api-catalog`, OpenAPI spec, links in `llms.txt` |
| **Callable** (30 pts) | `/.well-known/mcp.json`, `/.well-known/oauth-protected-resource`, live MCP JSON-RPC endpoint (`/mcp`, `/api/mcp`), MCP server card, A2A agent card, MCP/agent docs, x402 discovery |

Scoring: **A** ≥85 · **B** 70–84 · **C** 50–69 · **D** 30–49 · **F** <30.

## Usage

```bash
# human-readable summary
node bin/axlint.mjs scan example.com

# full JSON result
node bin/axlint.mjs scan example.com --json > example.json

# Markdown report
node bin/axlint.mjs scan example.com --md > example.md

# static HTML report
node bin/axlint.mjs scan example.com --html > example.html

# batch mode: scan a list of domains, write JSON + optional HTML report pages
node bin/axlint.mjs batch domains.txt --out out --site docs --concurrency 8
```

Zero runtime dependencies. Node 20+.

## Why

- 51% of B2B software buyers now start research with an AI chatbot more often than Google (G2, 2026).
- 48.6% of 1,000 audited SaaS ship zero agent standards; only 0.2% pass all six (SaaSCity, Nov 2026).
- MCP is the default tool layer for agents: the official registry grew from ~2,000 servers (Nov 2025) to 90k+ (Dec 2026).

AXLint is the free diagnostic. If you want the fixes done for you — `llms.txt`, crawler policy, markdown docs, schema, and a production remote MCP server — see **[AXLint services](https://benmooo.github.io/axlint/)**.

## Examples

- [`examples/mcp-server-template/`](examples/mcp-server-template/) — zero-dependency Streamable-HTTP MCP server template (pinned API base URL, client auth, rate limiting, argument validation, `node test.mjs` smoke tests).
- [`examples/llms-txt-example.md`](examples/llms-txt-example.md) — a good `/llms.txt` layout to copy.

## Services

Want the fixes done for you? **Quick Fix** ($49, 48h), **Agent-Readable Fix** ($149, 48–72h) and **MCP Launch** ($499, 5–7 days) — see [benmooo.github.io/axlint](https://benmooo.github.io/axlint/) and the [2026 Agent-Readiness Index](https://benmooo.github.io/axlint/index/2026-12.html).

## License

MIT
