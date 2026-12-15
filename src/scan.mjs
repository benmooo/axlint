// AXLint core scanner — zero dependencies, Node 20+.
// Checks whether a website/product is discoverable, readable, structured and callable by AI agents.

const UA = 'AXLint/0.1 (+https://github.com/benmooo/axlint)';
const DEFAULT_TIMEOUT = 7000;

export function normalizeTarget(input) {
  let u = String(input || '').trim();
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  try {
    const url = new URL(u);
    return { origin: url.origin, domain: url.hostname.replace(/^www\./, ''), host: url.hostname };
  } catch {
    throw new Error(`Invalid target: ${input}`);
  }
}

async function req(url, { method = 'GET', headers = {}, body, timeout = DEFAULT_TIMEOUT, redirect = 'follow' } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout);
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method,
      redirect,
      signal: ctrl.signal,
      headers: { 'user-agent': UA, ...headers },
      body,
    });
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    let text = '';
    if (method !== 'HEAD') {
      const buf = await res.arrayBuffer();
      text = Buffer.from(buf.slice(0, 512 * 1024)).toString('utf8');
    }
    return {
      ok: res.ok,
      status: res.status,
      url: res.url || url,
      headers: Object.fromEntries(res.headers.entries()),
      contentType: ct,
      text,
      ms: Date.now() - started,
    };
  } catch (e) {
    return { ok: false, status: 0, url, headers: {}, contentType: '', text: '', error: e.name === 'AbortError' ? 'timeout' : String(e.message || e), ms: Date.now() - started };
  } finally {
    clearTimeout(t);
  }
}

const stripHtml = (html = '') =>
  html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z#0-9]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

function isHtmlResponse(r) {
  if (!r || !r.text) return false;
  const head = r.text.slice(0, 400).toLowerCase();
  return r.contentType.includes('html') || head.includes('<!doctype html') || head.includes('<html');
}

function isValidLlmsTxt(r) {
  if (!r || r.status !== 200) return { valid: false, reason: `HTTP ${r?.status || 'error'}` };
  if (isHtmlResponse(r)) return { valid: false, reason: 'returns HTML (SPA catch-all?) instead of Markdown' };
  const t = r.text.trim();
  if (!t.startsWith('# ')) return { valid: false, reason: 'does not start with a Markdown H1 (# )' };
  if (t.length < 40) return { valid: false, reason: 'suspiciously short' };
  return { valid: true, reason: `${t.length} chars`, links: (t.match(/\]\(https?:\/\//g) || []).length };
}

function parseRobots(txt = '') {
  const groups = [];
  let cur = null;
  let lastWasAgent = false;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2].trim();
    if (key === 'user-agent') {
      if (!cur || !lastWasAgent) {
        cur = { agents: [], rules: [] };
        groups.push(cur);
      }
      cur.agents.push(val.toLowerCase());
      lastWasAgent = true;
    } else if (key === 'allow' || key === 'disallow') {
      if (!cur) {
        cur = { agents: ['*'], rules: [] };
        groups.push(cur);
      }
      cur.rules.push({ type: key, path: val });
      lastWasAgent = false;
    } else {
      lastWasAgent = false;
    }
  }
  return groups;
}

function agentAllowed(groups, agent) {
  // Longest-match semantics; specific group overrides *.
  const a = agent.toLowerCase();
  const relevant = groups.filter((g) => g.agents.includes(a));
  const gs = relevant.length ? relevant : groups.filter((g) => g.agents.includes('*'));
  let verdict = true;
  let best = -1;
  for (const g of gs) {
    for (const r of g.rules) {
      if (!r.path) continue; // empty disallow = allow all
      if (r.path === '/') {
        const len = 1;
        if (len > best) {
          best = len;
          verdict = r.type === 'allow';
        }
      }
    }
  }
  return verdict;
}

function extractJsonLd(html = '') {
  const out = [];
  const re = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    try {
      const parsed = JSON.parse(m[1].trim());
      out.push(parsed);
    } catch {
      /* ignore invalid */
    }
  }
  return out;
}

function collectTypes(node, acc = new Set()) {
  if (!node) return acc;
  if (Array.isArray(node)) {
    for (const n of node) collectTypes(n, acc);
    return acc;
  }
  if (typeof node === 'object') {
    const t = node['@type'];
    if (Array.isArray(t)) t.forEach((x) => acc.add(String(x)));
    else if (t) acc.add(String(t));
    if (node['@graph']) collectTypes(node['@graph'], acc);
  }
  return acc;
}

function findEmails(text = '') {
  const re = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
  const found = new Set();
  for (const m of text.matchAll(re)) {
    const e = m[0].toLowerCase();
    if (/\.(png|jpg|jpeg|gif|svg|webp|css|js)$/.test(e)) continue;
    if (/^(example|test|user|name|email|you|your|sentry|noreply|no-reply|donotreply)@/.test(e)) continue;
    found.add(e);
  }
  return [...found];
}

const CATEGORIES = [
  { id: 'discovery', name: 'Discoverable', max: 25, blurb: 'Can an AI assistant find and understand what you are?' },
  { id: 'readability', name: 'Readable', max: 25, blurb: 'Can an agent read your content without a browser?' },
  { id: 'structure', name: 'Structured', max: 20, blurb: 'Is your product described in machine-readable formats?' },
  { id: 'actionability', name: 'Callable', max: 30, blurb: 'Can an agent actually use or call your product?' },
];

const CHECKS = [
  // ---- discovery ----
  { id: 'llms_txt', cat: 'discovery', weight: 10, name: '/llms.txt is valid', fix: 'Publish a Markdown /llms.txt starting with an H1 that maps your key pages, docs, pricing and API.' },
  { id: 'llms_full_txt', cat: 'discovery', weight: 3, name: '/llms-full.txt exists', fix: 'Add /llms-full.txt with the full text of key docs so agents need fewer fetches.' },
  { id: 'robots_txt', cat: 'discovery', weight: 2, name: 'robots.txt exists', fix: 'Publish /robots.txt with sitemap and explicit AI-crawler rules.' },
  { id: 'sitemap', cat: 'discovery', weight: 2, name: 'XML sitemap advertised', fix: 'Add sitemap.xml and reference it from robots.txt.' },
  { id: 'robots_ai_allowed', cat: 'discovery', weight: 5, name: 'AI search/answer crawlers allowed', fix: 'Allow OAI-SearchBot, ChatGPT-User, ClaudeBot, Claude-User, PerplexityBot (and GPTBot if you want training/citations) in robots.txt.' },
  { id: 'content_signal', cat: 'discovery', weight: 3, name: 'Content-Signal / AI usage policy declared', fix: 'Declare an AI usage policy via robots.txt Content-Signal or a response header.' },

  // ---- readability ----
  { id: 'ssr_content', cat: 'readability', weight: 8, name: 'Homepage has server-rendered text', fix: 'Server-render or pre-render the core marketing/pricing/docs copy — many agents do not execute JavaScript.' },
  { id: 'markdown_negotiation', cat: 'readability', weight: 8, name: 'Markdown content negotiation (Accept: text/markdown)', fix: 'Support Accept: text/markdown on marketing/docs URLs (middleware, Worker or platform setting) — cuts token payload ~60x.' },
  { id: 'vary_accept', cat: 'readability', weight: 3, name: 'Vary: Accept set when negotiating Markdown', fix: 'Send Vary: Accept on negotiated responses to avoid CDN cache poisoning.' },
  { id: 'docs_present', cat: 'readability', weight: 2, name: 'Docs are reachable (docs.* or /docs)', fix: 'Put public documentation on docs.<domain> or /docs.' },
  { id: 'docs_llms_txt', cat: 'readability', weight: 2, name: 'Docs expose /llms.txt', fix: 'Add llms.txt on your docs site with links to the most-used guides and API references.' },
  { id: 'not_bot_blocked', cat: 'readability', weight: 2, name: 'Homepage reachable by non-browser clients', fix: 'Ensure bot protection / WAF does not challenge legitimate AI agents and crawlers on public pages.' },

  // ---- structure ----
  { id: 'json_ld', cat: 'structure', weight: 6, name: 'JSON-LD structured data (Organization/SoftwareApplication)', fix: 'Add valid JSON-LD for Organization + SoftwareApplication (name, description, offers, sameAs).' },
  { id: 'title_meta', cat: 'structure', weight: 2, name: 'Title and meta description', fix: 'Write a descriptive <title> and meta description.' },
  { id: 'og_tags', cat: 'structure', weight: 2, name: 'Open Graph tags', fix: 'Add og:title, og:description, og:image.' },
  { id: 'api_catalog', cat: 'structure', weight: 2, name: '/.well-known/api-catalog or machine-readable API link', fix: 'Publish /.well-known/api-catalog (RFC 9727) pointing to your OpenAPI description.' },
  { id: 'openapi', cat: 'structure', weight: 4, name: 'OpenAPI description discoverable', fix: 'Publish an OpenAPI 3.x document (e.g. /openapi.json) and link it from docs and llms.txt.' },
  { id: 'llms_links', cat: 'structure', weight: 4, name: 'llms.txt links to key resources', fix: 'Include ≥3 Markdown links in llms.txt (product, pricing, docs, API reference, FAQ).' },

  // ---- actionability ----
  { id: 'mcp_discovery', cat: 'actionability', weight: 8, name: 'MCP discovery file or endpoint documented', fix: 'Publish /.well-known/mcp.json (or server-card.json) pointing to your MCP server, and document the URL in llms.txt.' },
  { id: 'mcp_oauth_metadata', cat: 'actionability', weight: 3, name: 'MCP OAuth protected-resource metadata', fix: 'Expose /.well-known/oauth-protected-resource (RFC 9728) so agents can authenticate to your MCP server.' },
  { id: 'mcp_endpoint', cat: 'actionability', weight: 9, name: 'Live MCP endpoint responds', fix: 'Ship a remote MCP server (Streamable HTTP at /mcp) with typed tools, auth and rate limits.' },
  { id: 'mcp_server_card', cat: 'actionability', weight: 3, name: 'MCP server card published', fix: 'Publish /.well-known/mcp/server-card.json describing your server and its tools.' },
  { id: 'agent_card', cat: 'actionability', weight: 3, name: 'A2A agent card (/.well-known/agent-card.json)', fix: 'Add an A2A agent-card.json if your product exposes agent-to-agent workflows.' },
  { id: 'agent_docs', cat: 'actionability', weight: 2, name: 'MCP / agent usage is documented', fix: 'Document how AI agents connect to your product (MCP setup, API keys for agents, quickstart prompts).' },
  { id: 'x402', cat: 'actionability', weight: 2, name: 'x402 / paid-agent API discovery', fix: 'If you sell API calls to agents, publish /.well-known/x402.json or x402 payment requirements.' },
];

export async function scan(input, opts = {}) {
  const { origin, domain } = normalizeTarget(input);
  const scannedAt = new Date().toISOString();
  const log = opts.log || (() => {});

  // Kick off independent requests in parallel.
  const p = {
    home: req(origin + '/', { headers: { accept: 'text/html,application/xhtml+xml' } }),
    homeMd: req(origin + '/', { headers: { accept: 'text/markdown' } }),
    llms: req(origin + '/llms.txt'),
    llmsFull: req(origin + '/llms-full.txt'),
    robots: req(origin + '/robots.txt'),
    sitemap: req(origin + '/sitemap.xml', { method: 'HEAD' }),
    mcpJson: req(origin + '/.well-known/mcp.json'),
    mcpCard: req(origin + '/.well-known/mcp/server-card.json'),
    oauthMeta: req(origin + '/.well-known/oauth-protected-resource'),
    agentCard: req(origin + '/.well-known/agent-card.json'),
    apiCatalog: req(origin + '/.well-known/api-catalog'),
    x402: req(origin + '/.well-known/x402.json'),
    docs: req(origin + '/docs', { method: 'HEAD' }),
    openapi1: req(origin + '/openapi.json'),
    openapi2: req(origin + '/swagger.json'),
    openapi3: req(origin + '/api/openapi.json'),
    docsSub: req(`https://docs.${domain}/`, { method: 'HEAD' }).catch(() => ({ status: 0 })),
    mcpSubJson: req(`https://mcp.${domain}/.well-known/mcp.json`).catch(() => ({ status: 0 })),
    mcpSubCard: req(`https://mcp.${domain}/.well-known/mcp/server-card.json`).catch(() => ({ status: 0 })),
    mcpSubOauth: req(`https://mcp.${domain}/.well-known/oauth-protected-resource`).catch(() => ({ status: 0 })),
  };
  const r = {};
  for (const [k, v] of Object.entries(p)) r[k] = await v;
  log(`${domain}: core probes done`);

  // docs llms.txt (only if docs subdomain responds)
  r.docsLlms = r.docsSub.status === 200 ? await req(`https://docs.${domain}/llms.txt`) : { status: 0 };

  // MCP endpoint probe (JSON-RPC initialize, MCP 2025-06-18)
  const mcpBody = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'axlint', version: '0.1.0' } },
  });
  const mcpHeaders = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  // Candidates: same-origin /mcp + /api/mcp, common mcp.<domain> subdomain, plus any MCP URL published in HTML/llms.txt/robots.
  const mcpCandidates = new Set([origin + '/mcp', origin + '/api/mcp', `https://mcp.${domain}/mcp`]);
  const mcpHay = (r.home.status === 200 ? r.home.text : '') + '\n' + (r.llms.status === 200 ? r.llms.text : '') + '\n' + (r.robots.status === 200 ? r.robots.text : '');
  for (const m of mcpHay.matchAll(/https?:\/\/[a-z0-9.-]+\/[a-z0-9._\/-]*mcp\b/gi)) {
    try {
      const u = new URL(m[0].replace(/[.,;:)\]]+$/, ''));
      if (/\/mcp\/?$/i.test(u.pathname)) mcpCandidates.add(u.origin + u.pathname.replace(/\/$/, ''));
    } catch {}
  }
  if (r.llms.status === 200) {
    for (const m of r.llms.text.matchAll(/https?:\/\/[a-z0-9.-]+\/[a-z0-9._\/-]*mcp\b/gi)) {
      try { const u = new URL(m[0].replace(/[.,;:)\]]+$/, '')); mcpCandidates.add(u.origin + u.pathname.replace(/\/$/, '')); } catch {}
    }
  }
  r.mcpProbe = await Promise.all([...mcpCandidates].slice(0, 5).map((u) => req(u, { method: 'POST', headers: mcpHeaders, body: mcpBody, timeout: 9000 })));

  const checks = [];
  const add = (id, earned, status, evidence) => {
    const def = CHECKS.find((c) => c.id === id);
    checks.push({ ...def, earned: Math.round(earned * 100) / 100, status, evidence });
  };
  const pass = (id, evidence) => add(id, CHECKS.find((c) => c.id === id).weight, 'pass', evidence);
  const fail = (id, evidence) => add(id, 0, 'fail', evidence);
  const partial = (id, frac, evidence) => add(id, CHECKS.find((c) => c.id === id).weight * frac, 'partial', evidence);

  // ---------- DISCOVERY ----------
  const llmsValid = isValidLlmsTxt(r.llms);
  if (llmsValid.valid) pass('llms_txt', `valid: ${llmsValid.reason}, ${llmsValid.links} links`);
  else {
    if (r.llms.status === 200) fail('llms_txt', llmsValid.reason);
    else fail('llms_txt', `missing (HTTP ${r.llms.status || r.llms.error || 'error'})`);
  }
  const llmsFullValid = isValidLlmsTxt(r.llmsFull);
  if (llmsFullValid.valid) pass('llms_full_txt', `valid: ${llmsFullValid.reason}`);
  else fail('llms_full_txt', r.llmsFull.status === 200 ? llmsFullValid.reason : `missing (HTTP ${r.llmsFull.status || 'error'})`);
  const robotsTxt = r.robots.status === 200 ? r.robots.text : '';
  const robotsOk = robotsTxt && /user-agent\s*:/i.test(robotsTxt);
  if (robotsOk) pass('robots_txt', `${robotsTxt.length} bytes`);
  else fail('robots_txt', `missing (HTTP ${r.robots.status || 'error'})`);
  const sitemapAdvertised = /sitemap\s*:/i.test(robotsTxt);
  if (sitemapAdvertised || r.sitemap.status === 200) pass('sitemap', sitemapAdvertised ? 'listed in robots.txt' : 'GET /sitemap.xml 200');
  else fail('sitemap', 'not found in robots.txt or /sitemap.xml');

  const groups = parseRobots(robotsTxt);
  const keyAgents = ['OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-User', 'Claude-SearchBot', 'PerplexityBot', 'Perplexity-User'];
  const blockedAgents = robotsOk ? keyAgents.filter((a) => !agentAllowed(groups, a)) : [];
  if (!robotsOk) partial('robots_ai_allowed', 0.5, 'no robots.txt → default allow, but no explicit agent policy');
  else if (blockedAgents.length === 0) pass('robots_ai_allowed', `allows ${keyAgents.length} key search/answer agents`);
  else if (blockedAgents.length <= 2) partial('robots_ai_allowed', 0.5, `disallows: ${blockedAgents.join(', ')}`);
  else fail('robots_ai_allowed', `disallows: ${blockedAgents.join(', ')}`);

  const csHeader = r.home.headers['content-signal'] || '';
  if (/content-signal/i.test(robotsTxt) || csHeader) pass('content_signal', csHeader ? `header: ${csHeader.slice(0, 60)}` : 'declared in robots.txt');
  else fail('content_signal', 'no Content-Signal in robots.txt or headers');

  // ---------- READABILITY ----------
  const html = r.home.status === 200 ? r.home.text : '';
  const visible = stripHtml(html);
  if (r.home.status === 200 && visible.length >= 800) pass('ssr_content', `${visible.length} chars of server-rendered text`);
  else if (r.home.status === 200 && visible.length >= 250) partial('ssr_content', 0.5, `only ${visible.length} chars of server-rendered text (likely JS-heavy)`);
  else fail('ssr_content', r.home.status !== 200 ? `homepage HTTP ${r.home.status || r.home.error}` : `${visible.length} chars visible without JS`);

  const mdOk =
    r.homeMd.status === 200 &&
    !isHtmlResponse(r.homeMd) &&
    (r.homeMd.contentType.includes('markdown') || r.homeMd.contentType.includes('text/plain') || r.homeMd.text.trim().startsWith('# '));
  const mdVary = /accept/i.test(r.homeMd.headers['vary'] || '');
  if (mdOk) {
    pass('markdown_negotiation', `content-type: ${r.homeMd.contentType || 'n/a'}`);
    if (mdVary) pass('vary_accept', `Vary: ${r.homeMd.headers['vary']}`);
    else fail('vary_accept', 'markdown served but no Vary: Accept header (CDN cache risk)');
  } else {
    fail('markdown_negotiation', `returns ${r.homeMd.contentType || 'no content-type'} (not Markdown)`);
    fail('vary_accept', 'no markdown negotiation to vary');
  }

  const docsPresent = r.docsSub.status === 200 || r.docs.status === 200;
  if (docsPresent) pass('docs_present', r.docsSub.status === 200 ? `docs.${domain}` : '/docs');
  else fail('docs_present', 'neither docs.<domain> nor /docs responded 200');
  const docsLlms = isValidLlmsTxt(r.docsLlms);
  if (docsLlms.valid) pass('docs_llms_txt', `docs llms.txt valid: ${docsLlms.reason}`);
  else fail('docs_llms_txt', r.docsSub.status === 200 ? `docs.${domain}/llms.txt: ${docsLlms.reason}` : 'no docs subdomain to check');

  if (r.home.status === 200 && !/just a moment|checking your browser|cf-chl|attention required/i.test(r.home.text.slice(0, 2000))) pass('not_bot_blocked', 'homepage served to non-browser UA');
  else fail('not_bot_blocked', `homepage blocked/challenged (HTTP ${r.home.status || r.home.error})`);

  // ---------- STRUCTURE ----------
  const jsonLd = extractJsonLd(html);
  const types = new Set();
  jsonLd.forEach((j) => collectTypes(j, types));
  const goodTypes = [...types].filter((t) => /Organization|SoftwareApplication|WebSite|Product|WebPage|FAQPage|TechArticle|Corporation|Brand/i.test(t));
  if (goodTypes.length >= 1) pass('json_ld', `@type: ${goodTypes.slice(0, 6).join(', ')}`);
  else if (jsonLd.length) partial('json_ld', 0.5, `${jsonLd.length} JSON-LD block(s) but no core organization/software types`);
  else fail('json_ld', 'no JSON-LD found on homepage');

  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '';
  const desc = (html.match(/<meta[^>]+name=["']description["'][^>]*content=["']([^"']+)["']/i) || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]*name=["']description["']/i) || [])[1] || '';
  if (title.trim().length >= 8 && desc.trim().length >= 30) pass('title_meta', `title "${title.trim().slice(0, 50)}"`);
  else fail('title_meta', `title ${title.trim().length} chars, description ${desc.trim().length} chars`);

  const hasOg = /property=["']og:title["']/i.test(html) && /property=["']og:description["']/i.test(html);
  if (hasOg) pass('og_tags', 'og:title + og:description present');
  else fail('og_tags', 'missing og:title / og:description');

  const apiCatalogOk = r.apiCatalog.status === 200 && /[{[]/.test(r.apiCatalog.text.slice(0, 200));
  if (apiCatalogOk) pass('api_catalog', '/.well-known/api-catalog present');
  else fail('api_catalog', `/.well-known/api-catalog HTTP ${r.apiCatalog.status || 'error'}`);

  const oaCandidates = [r.openapi1, r.openapi2, r.openapi3].filter((x) => x.status === 200 && /"?openapi"?\s*[:=]/.test(x.text.slice(0, 4000)));
  const oaInText = /openapi\.(json|ya?ml)/i.test(llmsValid.valid ? r.llms.text : '') || /openapi\.(json|ya?ml)/i.test(html);
  if (oaCandidates.length) pass('openapi', `spec found at ${new URL(oaCandidates[0].url || origin).pathname}`);
  else if (oaInText) partial('openapi', 0.6, 'OpenAPI referenced in page/llms.txt but common JSON URLs did not return a spec');
  else fail('openapi', 'no OpenAPI spec at /openapi.json, /swagger.json or /api/openapi.json');

  if (llmsValid.valid && llmsValid.links >= 3) pass('llms_links', `${llmsValid.links} Markdown links`);
  else if (llmsValid.valid) partial('llms_links', 0.4, `only ${llmsValid.links} links in llms.txt`);
  else fail('llms_links', 'no valid llms.txt to link resources');

  // ---------- ACTIONABILITY ----------
  const isJson = (x) => x && x.status === 200 && /[{[]/.test((x.text || '').slice(0, 200));
  const mcpJsonOk = isJson(r.mcpJson) || isJson(r.mcpSubJson);
  const mcpJsonWhere = isJson(r.mcpJson) ? '/.well-known/mcp.json' : isJson(r.mcpSubJson) ? `mcp.${domain}/.well-known/mcp.json` : '';
  const probeHit = r.mcpProbe.find((x) => x.status === 200 && /jsonrpc|"result"|mcp-session-id/i.test(x.text + JSON.stringify(x.headers)));
  const probeProtected = r.mcpProbe.find((x) => x.status === 401 || x.status === 403);
  const endpointMention = /\bMCP\b|\/mcp\b|mcp\./i.test((llmsValid.valid ? r.llms.text : '') + '\n' + html);
  if (mcpJsonOk || probeHit) pass('mcp_discovery', mcpJsonOk ? `${mcpJsonWhere} present` : `live endpoint found: ${probeHit.url}`);
  else if (endpointMention || probeProtected) partial('mcp_discovery', 0.4, endpointMention ? 'MCP mentioned on site but no discovery file / live probe' : 'MCP endpoint exists but requires auth and is not advertised');
  else fail('mcp_discovery', 'no /.well-known/mcp.json, no MCP endpoint, no MCP mention');

  const oauthSource = [r.oauthMeta, r.mcpSubOauth].find((x) => x && x.status === 200 && /authorization_servers|"resource"/.test((x.text || '').slice(0, 1000)));
  if (oauthSource) pass('mcp_oauth_metadata', `oauth-protected-resource present (${new URL(oauthSource.url || origin).host})`);
  else fail('mcp_oauth_metadata', `/.well-known/oauth-protected-resource HTTP ${r.oauthMeta.status || 'error'}`);

  if (probeHit) pass('mcp_endpoint', `JSON-RPC initialize answered at ${probeHit.url.replace(/^https?:\/\//, '')}`);
  else if (probeProtected) partial('mcp_endpoint', 0.5, `MCP endpoint answers HTTP ${probeProtected.status} (auth required) at ${probeProtected.url.replace(/^https?:\/\//, '')}`);
  else fail('mcp_endpoint', 'no JSON-RPC MCP endpoint at /mcp, /api/mcp or mcp.<domain>/mcp');

  const cardSource = [r.mcpCard, r.mcpSubCard].find(isJson);
  if (cardSource) pass('mcp_server_card', `server-card.json present (${new URL(cardSource.url || origin).host})`);
  else fail('mcp_server_card', `/.well-known/mcp/server-card.json HTTP ${r.mcpCard.status || 'error'}`);

  const a2aOk = isJson(r.agentCard);
  if (a2aOk) pass('agent_card', '/.well-known/agent-card.json present');
  else fail('agent_card', `/.well-known/agent-card.json HTTP ${r.agentCard.status || 'error'}`);

  const agentDocs = /\bMCP\b|model context protocol|AI agents?|agent quickstart/i.test((llmsValid.valid ? r.llms.text : '') + '\n' + (r.docs.status === 200 ? r.docs.text : '') + '\n' + visible);
  if (agentDocs) pass('agent_docs', 'MCP/agent usage mentioned in public content');
  else fail('agent_docs', 'no mention of MCP or agent usage');

  const x402Ok = (r.x402.status === 200 && /[{[]/.test(r.x402.text.slice(0, 200))) || /x402/i.test((llmsValid.valid ? r.llms.text : '') + html);
  if (x402Ok) pass('x402', 'x402 discovery present/mentioned');
  else fail('x402', 'no x402 discovery');

  // ---------- AGGREGATE ----------
  const categories = CATEGORIES.map((c) => {
    const cs = checks.filter((x) => x.cat === c.id);
    const score = Math.round(cs.reduce((s, x) => s + x.earned, 0) * 10) / 10;
    return { ...c, score };
  });
  const score = Math.round(checks.reduce((s, x) => s + x.earned, 0));
  const grade = score >= 85 ? 'A' : score >= 70 ? 'B' : score >= 50 ? 'C' : score >= 30 ? 'D' : 'F';
  const gradeLabel =
    grade === 'A' ? 'Agent-ready' : grade === 'B' ? 'Almost agent-ready' : grade === 'C' ? 'Partially agent-ready' : grade === 'D' ? 'Weak agent surface' : 'Invisible to AI agents';

  const emails = [...new Set([...findEmails(html), ...findEmails(stripHtml(html))])];
  const result = {
    target: input,
    origin,
    domain,
    scannedAt,
    score,
    grade,
    gradeLabel,
    categories,
    checks,
    meta: {
      title: title.trim().slice(0, 140),
      description: desc.trim().slice(0, 220),
      emails,
      llmsLinks: llmsValid.links || 0,
      docsSubdomain: r.docsSub.status === 200,
      homepageStatus: r.home.status,
      homepageBytes: r.home.text.length,
    },
  };
  return result;
}

export { CHECKS, CATEGORIES };
