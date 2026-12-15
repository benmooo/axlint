// Tool definitions for the MCP Launch template.
// Each tool is read-only by default and proxies to the client's API at API_BASE_URL (pinned via env).
// Replace the example tools below with up to 8 tools derived from the client's public API.
//
// Rules:
//  - Never take a base URL / host from tool arguments (prevents credential exfiltration).
//  - Send the API key only in a header to API_BASE_URL.
//  - Describe outcomes, inputs, limits and side effects clearly (tool descriptions are the model's UI).

async function apiGet(ctx, pathAndQuery) {
  const url = ctx.baseUrl + pathAndQuery;
  if (!url.startsWith(ctx.baseUrl + '/')) throw new Error('refusing to call non-pinned host');
  const res = await ctx.fetchImpl(url, {
    headers: {
      accept: 'application/json',
      ...(ctx.apiKey ? { authorization: `Bearer ${ctx.apiKey}` } : {}),
      'user-agent': 'axlint-mcp/1.0',
    },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`upstream ${res.status}: ${text.slice(0, 240)}`);
  try { return JSON.parse(text); } catch { return text; }
}

export const tools = [
  {
    name: 'search_items',
    title: 'Search items',
    description: 'Search the catalog by free-text query. Returns up to `limit` matching items with id, name and summary. Read-only.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: { type: 'string', description: 'Free-text search query (1-200 chars).' },
        limit: { type: 'integer', minimum: 1, maximum: 25, description: 'Maximum results to return (default 10).' },
      },
      required: ['query'],
    },
    annotations: { readOnlyHint: true, idempotentHint: true },
    handler: async (args, ctx) => {
      const q = new URLSearchParams({ q: args.query, limit: String(args.limit ?? 10) });
      return apiGet(ctx, `/v1/items?${q.toString()}`);
    },
  },
  {
    name: 'get_item',
    title: 'Get item details',
    description: 'Fetch the full record for one item by its id, including pricing/limits if available. Read-only.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { id: { type: 'string', description: 'Item id returned by search_items.' } },
      required: ['id'],
    },
    annotations: { readOnlyHint: true, idempotentHint: true },
    handler: async (args, ctx) => {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(args.id)) throw new Error('invalid item id');
      return apiGet(ctx, `/v1/items/${encodeURIComponent(args.id)}`);
    },
  },
  {
    name: 'get_pricing',
    title: 'Get current pricing and plans',
    description: 'Return the current public pricing, plan limits and overage rules. Read-only.',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
    annotations: { readOnlyHint: true, idempotentHint: true },
    handler: async (_args, ctx) => apiGet(ctx, '/v1/pricing'),
  },
];
