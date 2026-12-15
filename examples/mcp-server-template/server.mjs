#!/usr/bin/env node
// AXLint MCP Launch template — zero-dependency Streamable-HTTP MCP server.
// Implements JSON-RPC 2.0 methods: initialize, notifications/initialized, ping, tools/list, tools/call.
// Security defaults: pinned API_BASE_URL (from env, never from user input), server-side API key,
// per-IP rate limiting, read-only tools, argument validation against each tool's inputSchema.
//
// Usage: cp .env.example .env && edit && node server.mjs
import http from 'node:http';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { tools } from './tools.mjs';

const PORT = Number(process.env.PORT || 8787);
const API_BASE_URL = (process.env.API_BASE_URL || '').replace(/\/$/, '');
const API_KEY = process.env.API_KEY || '';
const MCP_API_KEY = process.env.MCP_API_KEY || ''; // if set, clients must send Authorization: Bearer <key>
const RATE_LIMIT_RPM = Number(process.env.RATE_LIMIT_RPM || 60);
const SERVER_NAME = process.env.SERVER_NAME || 'axlint-mcp-template';
const SERVER_VERSION = '1.0.0';
const ALLOWED_TOOLS = new Set(tools.map((t) => t.name));
if (!API_BASE_URL) console.warn('[warn] API_BASE_URL not set — tool calls will fail until configured');

// ---- tiny sliding-window rate limiter per client key ----
const hits = new Map();
function rateLimited(key) {
  const now = Date.now();
  const win = (hits.get(key) || []).filter((t) => now - t < 60_000);
  if (win.length >= RATE_LIMIT_RPM) { hits.set(key, win); return true; }
  win.push(now);
  hits.set(key, win);
  return false;
}

// ---- minimal JSON-schema validation (type/required/enum/minimum/maximum) ----
function validate(schema, value, pathStr = '') {
  const errors = [];
  if (!schema || typeof schema !== 'object') return errors;
  const t = schema.type;
  if (t === 'object') {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return [`${pathStr || 'arguments'} must be an object`];
    for (const req of schema.required || []) if (!(req in value)) errors.push(`missing required field: ${pathStr}${req}`);
    for (const [k, v] of Object.entries(value)) {
      const sub = schema.properties?.[k];
      if (sub) errors.push(...validate(sub, v, pathStr + k + '.'));
      else if (schema.additionalProperties === false) errors.push(`unknown field: ${pathStr}${k}`);
    }
  } else if (t === 'string') {
    if (typeof value !== 'string') errors.push(`${pathStr.slice(0, -1)} must be a string`);
    else if (schema.enum && !schema.enum.includes(value)) errors.push(`${pathStr.slice(0, -1)} must be one of: ${schema.enum.join(', ')}`);
  } else if (t === 'number' || t === 'integer') {
    if (typeof value !== 'number' || (t === 'integer' && !Number.isInteger(value))) errors.push(`${pathStr.slice(0, -1)} must be a${t === 'integer' ? 'n integer' : ' number'}`);
    else {
      if (typeof schema.minimum === 'number' && value < schema.minimum) errors.push(`${pathStr.slice(0, -1)} must be >= ${schema.minimum}`);
      if (typeof schema.maximum === 'number' && value > schema.maximum) errors.push(`${pathStr.slice(0, -1)} must be <= ${schema.maximum}`);
    }
  } else if (t === 'boolean') {
    if (typeof value !== 'boolean') errors.push(`${pathStr.slice(0, -1)} must be a boolean`);
  }
  return errors;
}

function sendJson(res, status, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body), ...extraHeaders });
  res.end(body);
}

function rpcResult(id, result) { return { jsonrpc: '2.0', id, result }; }
function rpcError(id, code, message, data) { return { jsonrpc: '2.0', id, error: { code, message, ...(data ? { data } : {}) } }; }

async function handleRpc(msg) {
  const { id, method, params } = msg || {};
  if (typeof method !== 'string') return rpcError(id ?? null, -32600, 'Invalid Request');
  // notifications (no id) — accept & no response
  if (method.startsWith('notifications/')) return null;
  if (method === 'initialize') {
    return rpcResult(id, {
      protocolVersion: params?.protocolVersion || '2025-06-18',
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      instructions: 'Read-only tools over the product API. Call tools/list for available tools.',
    });
  }
  if (method === 'ping') return rpcResult(id, {});
  if (method === 'tools/list') {
    return rpcResult(id, { tools: tools.map(({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations })) });
  }
  if (method === 'tools/call') {
    const name = params?.name;
    const args = params?.arguments || {};
    if (!ALLOWED_TOOLS.has(name)) return rpcError(id, -32602, `Unknown tool: ${name}`);
    const tool = tools.find((t) => t.name === name);
    const errs = validate(tool.inputSchema, args, 'arguments.');
    if (errs.length) return rpcResult(id, { isError: true, content: [{ type: 'text', text: 'Invalid arguments: ' + errs.join('; ') }] });
    try {
      const out = await tool.handler(args, { baseUrl: API_BASE_URL, apiKey: API_KEY, fetchImpl: fetch });
      const text = typeof out === 'string' ? out : JSON.stringify(out, null, 2);
      return rpcResult(id, { content: [{ type: 'text', text }] });
    } catch (e) {
      return rpcResult(id, { isError: true, content: [{ type: 'text', text: `Tool ${name} failed: ${String(e.message || e).slice(0, 300)}` }] });
    }
  }
  return rpcError(id ?? null, -32601, `Method not found: ${method}`);
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, `http://localhost:${PORT}`);
    if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/health')) {
      return sendJson(res, 200, { ok: true, server: SERVER_NAME, version: SERVER_VERSION, transport: 'streamable-http', endpoint: '/mcp', tools: tools.length });
    }
    if (u.pathname !== '/mcp') return sendJson(res, 404, { error: 'not found' });
    if (req.method !== 'POST') {
      return sendJson(res, 405, { error: 'method not allowed — use POST /mcp with JSON-RPC' }, { allow: 'POST' });
    }
    const clientKey = req.headers['x-forwarded-for']?.toString().split(',')[0].trim() || req.socket.remoteAddress || 'unknown';
    if (rateLimited(clientKey)) return sendJson(res, 429, rpcError(null, -32000, 'rate limit exceeded — retry in a minute'), { 'retry-after': '60' });

    // Auth: require Bearer MCP_API_KEY if configured
    if (MCP_API_KEY) {
      const auth = req.headers.authorization || '';
      if (auth !== `Bearer ${MCP_API_KEY}`) {
        return sendJson(res, 401, rpcError(null, -32001, 'unauthorized'), { 'www-authenticate': 'Bearer realm="mcp"' });
      }
    }
    // Body
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > 256 * 1024) return sendJson(res, 413, rpcError(null, -32600, 'payload too large'));
      chunks.push(c);
    }
    let parsed;
    try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return sendJson(res, 400, rpcError(null, -32700, 'Parse error')); }
    if (Array.isArray(parsed)) {
      const results = (await Promise.all(parsed.map(handleRpc))).filter(Boolean);
      return sendJson(res, 200, results);
    }
    const result = await handleRpc(parsed);
    if (result === null) { res.writeHead(202); return res.end(); }
    return sendJson(res, 200, result);
  } catch (e) {
    return sendJson(res, 500, rpcError(null, -32603, 'internal error', String(e.message || e).slice(0, 200)));
  }
});

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  server.listen(PORT, () => console.log(`[${SERVER_NAME}] listening on :${PORT} — MCP endpoint POST /mcp (${tools.length} tools)`));
}
export { server, handleRpc };
