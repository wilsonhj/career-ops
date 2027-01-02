// User-supplied job alerts. No account access. Only known posting routes are
// accepted, and only the visible card immediately above a link supplies pay.
import { aggregatorPostingId } from '../url-key.mjs';
import { payFromCard } from './posting-terms.mjs';
import { htmlToLines } from '../providers/_html-to-text.mjs';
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
  if (host === 'nextplay.so') {
    const key = aggregatorPostingId(u.href);
    if (key) return { id: 'np-' + key.id, url: 'https://nextplay.so' + u.pathname, source: 'Next Play' };
  }
}

function cardText(text) {
  return htmlToLines(text.replace(/=\r?\n/g, '').replace(/=3D/gi, '=').replaceAll('&amp;', '&'), true);
}

function cards(cleaned) {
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
    } else if (/^(from|to|cc|subject|date|content-type|content-transfer-encoding|reply-to|mime-version)\s*:/i.test(line) || line.length > 400 || /[<>]/.test(line)) {
      block = [];
    } else {
      block.push(line);
      if (block.length > 7) block.shift();
    }
  }
  return index;
}

export function planJobImport(text, seen, options = {}) {
  if (typeof text !== 'string' || text.length > LINKEDIN_IMPORT_MAX_CHARS) return planLinkedInImport(text, seen, options);
  const cleaned = cardText(text);
  const plan = planLinkedInImport(cleaned, seen, options);
  if (plan.error || !cleaned.trim()) return plan;
  const extra = [...cards(cleaned).values()].filter(j => j.source);
  if (!extra.length) return plan;
  const known = cards(seen || '');
  for (const { id, url, source } of extra) {
    // The posting ID survives a title/slug change. Keep the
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
  const text = cardText(body);
  const index = cards(text);
  const jobs = [...linkedInJobsFromText(text), ...[...index.values()].filter(j => j.source)];
  return offersFromCards(jobs, text, index);
}

export function alertOffers(jobs, text) {
  const cleaned = cardText(text);
  return offersFromCards(jobs, cleaned, cards(cleaned));
}

function offersFromCards(jobs, text, index) {
  const linkedin = linkedInOffers(jobs.filter(j => !j.source), text);
  let i = 0;
  return jobs.map(job => {
    const card = index.get(job.id);
    const block = card?.block ?? [];
    const pay = payFromCard(block);
    if (!job.source) return { ...linkedin[i++], ...pay };
    const fields = block.filter(line => !/^(?:[$€£]|\d+(\.\d+)?%|(?:annual )?(?:base|salary|total comp|compensation|OTE|TC)\b|equity\b|no equity|offers equity|stock options|RSUs?\b|apply$|apply now|view job)/i.test(line));
    const places = /^(?:remote|hybrid|on-?site)(?:$|\s*[-,(\/|·•]|\s+\S+$)|\b(?:remote|hybrid|on-?site)\)?$|,\s*[A-Z]{2}$/i;
    const placeIndex = fields.findLastIndex((line, i) => i > 0 && places.test(line));
    const location = fields[placeIndex] ?? '';
    const [title, company] = fields.filter((_, i) => i !== placeIndex);
    return { url: job.url, ...(card?.url && card.url !== job.url && { sourceUrl:card.url }), source: job.source, title: title?.slice(0,120) || 'Job alert',
      company: company?.slice(0,120) || card?.slug || job.source, location: location.slice(0,120), ...pay, recordSource: true };
  });
}
