// Streamable HTTP, JSON or SSE. No profile writes, messaging, bulk export or
// automatic pagination. An authorized OAuth client supplies a short-lived
// access token for this exact resource. Never accept browser session cookies.
import { payFromCard } from '../../lib/posting-terms.mjs';
import { HOURS_PER_YEAR } from '../../lib/comp-fields.mjs';
import { normalizeEquity, parseEquity, payBand } from '../../lib/opportunity-evidence.mjs';

const endpoint = 'https://nextplay.so/mcp';
const periodsPerYear = { year: 1, month: 12, week: 52, day: 260, hour: HOURS_PER_YEAR };
const string = v => typeof v === 'string' ? v.trim().slice(0, 250) : '';

export function nextPlayJob(raw) {
  const title = string(raw?.title ?? raw?.job_title);
  const company = string(raw?.company?.name ?? raw?.company_name ?? raw?.company);
  const location = string(raw?.location ?? raw?.location_text);
  const link = raw?.url ?? raw?.job_url ?? raw?.jobUrl ?? raw?.apply_url;
  if (!title || !company || typeof link !== 'string' || link.length > 2000) return null;
  let url;
  try { url = new URL(link); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  const remote = raw?.remote === true || raw?.is_remote === true;
  const pay = payFromCard([string(raw?.salary), string(raw?.compensation)]);
  const salary = payBand(raw?.salary, raw?.salary?.basis);
  const band = payBand(raw?.compensation, raw?.compensation?.basis) ?? salary;
  if (band?.basis === 'total' && salary?.basis === 'base') pay.basePay = salary;
  if (band) {
    const { min, max, currency, period } = band;
    const scale = periodsPerYear[period];
    const posted = { ...(min && { min }), ...(max && { max }) };
    pay.salary = scale ? {
      currency, period, posted,
      ...(min && { min: min * scale }), ...(max && { max: max * scale }),
    } : { currency, ...posted };
    pay.payBasis = band.basis;
  }
  const equity = normalizeEquity(raw?.equity) ?? parseEquity(string(raw?.equity));
  return {
    title, company, url: url.href,
    location: remote && !/\bremote\b/i.test(location) ? [location, 'Remote'].filter(Boolean).join(', ') : location,
    ...(remote && { workplaceType: 'remote' }), ...pay, ...(equity && { equity }),
  };
}

function resultRows(result) {
  if (result?.isError) throw new Error('Next Play declined the search. Check account access and the query.');
  let value = result?.structuredContent;
  if (!value) {
    const text = result?.content?.find(c => c?.type === 'text')?.text;
    try { value = JSON.parse(text); } catch { throw new Error('Expected structured Next Play results. Import selected links manually.'); }
  }
  const rows = Array.isArray(value) ? value : value?.jobs ?? value?.results ?? value?.data?.jobs;
  if (!Array.isArray(rows)) throw new Error('Next Play returned an unknown results format.');
  const jobs = rows.slice(0, 20).map(nextPlayJob).filter(Boolean);
  if (rows.length && !jobs.length) throw new Error('No usable job links in Next Play results. Check the connector schema.');
  return jobs;
}

// A stream can carry notifications before the reply and remain open after
// it. Returning from the loop cancels the reader once we have our response.
async function rpcReply(response, id) {
  if (!/^text\/event-stream\b/i.test(response.headers?.get('content-type') || '')) return response.json();
  let pending = '';
  let endedWithCR = false;
  let data = [];
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    // A CRLF can straddle two reads. Count it as a single line ending.
    const text = endedWithCR && chunk.startsWith('\n') ? chunk.slice(1) : chunk;
    endedWithCR = chunk.endsWith('\r');
    const lines = text.split(/\r\n?|\n/);
    lines[0] = pending + lines[0];
    pending = lines.pop();
    for (const line of lines) {
      if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
      if (line || !data.length) continue;
      const message = data.join('\n');
      data = [];
      if (!message) continue;
      const payload = JSON.parse(message);
      if (payload?.id === id && !payload.method) return payload;
    }
  }
  throw new Error('Next Play stream ended without a matching response.');
}

export default {
  async search(query, ctx) {
    const token = ctx.env.NEXTPLAY_ACCESS_TOKEN;
    if (!token || /\s/.test(token)) throw new Error('A Next Play MCP OAuth access token is required.');
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: 'Bearer ' + token };
    async function rpc(method, params, id) {
      const response = await ctx.fetch(endpoint, {
        method: 'POST', headers: { ...headers },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        maxBytes: 2_000_000,
      });
      if (!response.ok) throw new Error('Next Play MCP returned HTTP ' + response.status + ' at ' + method);
      if (id === undefined) { await response.body?.cancel(); return; }
      const payload = await rpcReply(response, id);
      if (payload?.id !== id || payload.error || !payload.result) throw new Error('Next Play MCP failed at ' + method);
      const session = response.headers?.get('mcp-session-id');
      if (session) headers['Mcp-Session-Id'] = session;
      return payload.result;
    }
    const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {},
      clientInfo: { name: 'career-ops', version: '1.0.0' } }, 1);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(init.protocolVersion)) throw new Error('Missing MCP protocol version.');
    headers['MCP-Protocol-Version'] = init.protocolVersion;
    await rpc('notifications/initialized', {});
    const { tools } = await rpc('tools/list', {}, 2);
    const schema = tools?.find(tool => tool.name === 'search_jobs')?.inputSchema;
    if (!schema) throw new Error('Next Play search_jobs is unavailable for this grant.');
    const props = schema.properties || {};
    const key = ['query','keywords','q','role','search'].find(k => props[k]?.type === 'string');
    let args;
    if (query.trim().startsWith('{')) args = JSON.parse(query);
    else if (key) args = { [key]: query };
    else throw new Error('Supply search_jobs arguments as JSON. Available fields: ' + Object.keys(props).join(', '));
    if (!args || Array.isArray(args) || Object.keys(args).some(k => !Object.hasOwn(props, k))) {
      throw new Error('Invalid search_jobs fields. Available fields: ' + Object.keys(props).join(', '));
    }
    for (const k of ['limit', 'page_size', 'pageSize']) {
      if (Object.hasOwn(props, k)) args[k] = Number.isInteger(args[k]) ? Math.min(20, Math.max(1, args[k])) : 10;
    }
    if (schema.required?.some(k => !Object.hasOwn(args, k))) throw new Error('Required search fields: ' + schema.required.join(', '));
    return resultRows(await rpc('tools/call', { name: 'search_jobs', arguments: args }, 3));
  },
};
