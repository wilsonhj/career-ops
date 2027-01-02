// User-supplied job alerts. No account access. Only known posting routes are
// accepted, and only the visible card immediately above a link supplies pay.
import { payFromCard } from './posting-terms.mjs';
import { linkedInOffers, linkedInJobsFromText, planLinkedInImport, LINKEDIN_IMPORT_MAX_CHARS } from './linkedin-import.mjs';
import { linkedInJobId } from './linkedin-url.mjs';

const LINK = /https?:\/\/[^\s"'<>]+/gi;

function posting(raw) {
  let u;
  try { u = new URL(raw.replace(/[),.;!?\]]+$/g, '')); } catch { return; }
  if (u.protocol !== 'https:' || u.port || u.username || u.password) return;
  const host = u.hostname.replace(/^www\./, '');
  const id = linkedInJobId(u);
  if (id) return { id };
  if (host === 'wellfound.com') {
    const m = /^\/jobs\/(\d+)(?:-[a-z0-9-]+)?\/?$/i.exec(u.pathname);
    if (m) return { id: 'wf-' + m[1], url: 'https://wellfound.com' + u.pathname, source: 'Wellfound' };
  }
  if (host === 'ycombinator.com') {
    const m = /^\/companies\/([\w-]+)\/jobs\/([a-z0-9]+)(?:-[\w-]+)?\/?$/i.exec(u.pathname);
    if (m) return { id: 'yc-' + m[1] + '-' + m[2], url: 'https://www.ycombinator.com' + u.pathname, source: 'YC', slug: m[1] };
  }
  if (host === 'nextplay.so' && /^\/jobs?\/[\w-]+\/?$/i.test(u.pathname)) {
    return { id: 'np-' + u.pathname, url: 'https://nextplay.so' + u.pathname, source: 'Next Play' };
  }
}

function cards(text) {
  const cleaned = text.replace(/=\r?\n/g, '').replace(/=3D/gi, '=').replaceAll('&amp;', '&');
  const index = new Map();
  let block = [];
  for (const raw of cleaned.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/https?:\/\//i.test(line)) {
      for (const [url] of line.matchAll(LINK)) {
        const job = posting(url);
        if (job && !index.has(job.id)) index.set(job.id, { ...job, block });
      }
      block = [];
    } else if (/^(from|to|cc|subject|date|content-type|reply-to|mime-version):/i.test(line) || line.length > 400 || /[<>]/.test(line)) {
      block = [];
    } else {
      block.push(line);
      if (block.length > 7) block.shift();
    }
  }
  return index;
}

export function planJobImport(text, seen, options = {}) {
  const plan = planLinkedInImport(text, seen, options);
  if (plan.error || !text?.trim()) return plan;
  const extra = [...cards(text).values()].filter(j => j.source);
  if (!extra.length) return plan;
  const known = cards(seen || '');
  for (const { id, url, source } of extra) {
    // The numeric posting ID survives a title/slug change. Keep the
    // existing link for the queue join and remember the new alias.
    const prior = known.get(id);
    if (prior) plan.already.push({ id, url: prior.url, source });
    else plan.added.push({ id, url, source });
  }
  plan.found += extra.length;
  plan.message = options.dryRun
    ? plan.added.length + ' new jobs found. Nothing was saved.'
    : plan.added.length + (plan.added.length === 1 ? ' job added.' : ' jobs added.') +
      (plan.already.length ? ' ' + plan.already.length + ' already saved.' : '');
  return plan;
}

// Never use a digest subject as the company or role of every card.
export function emailJobCards(body) {
  if (typeof body !== 'string' || body.length > LINKEDIN_IMPORT_MAX_CHARS) return [];
  const jobs = [...linkedInJobsFromText(body), ...[...cards(body).values()].filter(j => j.source)];
  return alertOffers(jobs, body);
}

export function alertOffers(jobs, text) {
  const index = cards(text);
  const linkedin = linkedInOffers(jobs.filter(j => !j.source), text);
  let i = 0;
  return jobs.map(job => {
    const card = index.get(job.id);
    const block = card?.block ?? [];
    const pay = payFromCard(block);
    if (!job.source) return { ...linkedin[i++], ...pay };
    const fields = block.filter(line => !/^(?:[$€£]|\d+(\.\d+)?%|(?:annual )?(?:base|salary|total comp|compensation|OTE|TC)\b|equity\b|no equity|offers equity|stock options|RSUs?\b|apply now|view job)/i.test(line));
    const places = /^(?:remote|hybrid|on-?site)(?:$|\s*[-,(\/|·•]|\s+\S+$)|\b(?:remote|hybrid|on-?site)\)?$|,\s*[A-Z]{2}$/i;
    const location = fields.find(line => places.test(line)) ?? '';
    const [title, company] = fields.filter(line => !places.test(line));
    return { url: job.url, ...(card?.url && card.url !== job.url && { sourceUrl:card.url }), source: job.source, title: title?.slice(0,120) || 'Job alert',
      company: company?.slice(0,120) || card?.slug || job.source, location: location.slice(0,120), ...pay, recordSource: true };
  });
}
