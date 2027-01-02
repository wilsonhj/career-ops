// Optional structured observations. Markdown remains the queue. No raw email or JD is stored.
import { readFileSync, lstatSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { aggregatorPostingId, stripTrackingParams } from '../url-key.mjs';
import { countryNameFromIso } from '../providers/_country.mjs';

const field = (x, limit = 100) => typeof x === 'string' ? x.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, limit) : '';
const positive = x => Number.isFinite(x) && x > 0 && x < 1e12;
const code = x => /^[A-Za-z]{3}$/.test(field(x)) ? field(x).toUpperCase() : '';

export function normalizeEquity(value) {
  if (value?.status === 'none') return { status: 'none' };
  const { minPct, maxPct = minPct } = value ?? {};
  if (Number.isFinite(minPct) && minPct >= 0 && positive(maxPct) && minPct <= maxPct && maxPct <= 100) {
    return { status: 'quantified', minPct, maxPct };
  }
  if (value?.status === 'offered') {
    const instrument = ['options','RSUs'].includes(value.instrument) ? value.instrument : '';
    return { status: 'offered', ...(instrument && { instrument }) };
  }
  return undefined;
}

export function parseEquity(value) {
  const text = field(value, 500);
  if (/\b(?:no equity|equity not offered)\b/i.test(text)) return { status: 'none' };
  if (/\bno (?:stock options|RSUs?)\b/i.test(text)) return;
  const match = text.match(/(?:^|[•·]|equity\s*:?)\s*(\d{1,3}(?:\.\d+)?)\s*%(?:\s*[-–—]\s*(\d{1,3}(?:\.\d+)?)\s*%)?\s*(?:equity)?(?:$|[•·])/i);
  if (match && Number(match[1]) === 0 && !Number(match[2])) return { status: 'none' };
  if (match) return normalizeEquity({ minPct: Number(match[1]), maxPct: Number(match[2] ?? match[1]) });
  if (/\bRSUs?\b/i.test(text)) return { status: 'offered', instrument: 'RSUs' };
  if (/\bstock options\b/i.test(text)) return { status: 'offered', instrument: 'options' };
  if (/\b(?:offers? equity|equity offered|plus equity|equity included)\b|[+•]\s*equity\b/i.test(text)) return { status: 'offered' };
}

// Pay is never derived from option values. Keep single-ended bands single-ended.
export function payBand(salary, basis) {
  if (!salary || typeof salary !== 'object') return undefined;
  const { min, max } = salary.posted ?? salary;
  if (!positive(min) && !positive(max)) return undefined;
  if (positive(min) && positive(max) && min > max) return undefined;
  return {
    ...(positive(min) ? { min } : {}), ...(positive(max) ? { max } : {}),
    currency: code(salary.currency),
    period: ['year','month','week','day','hour'].includes(salary.period) ? salary.period : 'unknown',
    basis: ['base','total','ote'].includes(basis) ? basis : 'unknown',
  };
}

function normalizeTier(raw) {
  const label = field(raw?.label);
  const pay = payBand(raw?.pay, raw?.pay?.basis);
  const equity = normalizeEquity(raw?.equity);
  return { ...(label && { label }), ...(pay && { pay }), ...(equity && { equity }), ...(raw?.bonus === true && { bonus: true }) };
}

export function opportunityFields(job) {
  const fields = {};
  if (['remote','hybrid','onsite'].includes(job?.workplaceType)) fields.workplaceType = job.workplaceType;
  if (['base','total','ote'].includes(job?.payBasis)) fields.payBasis = job.payBasis;
  const basePay = payBand(job?.basePay, 'base');
  if (basePay) fields.basePay = basePay;
  const equity = normalizeEquity(job?.equity);
  if (equity) fields.equity = equity;
  if (Array.isArray(job?.payTiers) && job.payTiers.length) {
    fields.payTiers = job.payTiers.slice(0, 40).map(normalizeTier);
  }
  const countries = job?.eligibleCountries ?? job?.allowedCountries ?? job?.remoteCountries ?? job?.hiringCountries;
  if (Array.isArray(countries)) {
    const places = countries.slice(0, 100).map(c => field(c, 64)).filter(Boolean).map(c => countryNameFromIso(c) || c);
    if (places.length) fields.eligibleCountries = [...new Set(places)];
  }
  if (job?.regionRestricted === true) fields.regionRestricted = true;
  if (job?.requiresTravel === true) fields.requiresTravel = true;
  return fields;
}

export function evidencePath(pipelinePath) {
  const name = basename(pipelinePath);
  return join(dirname(pipelinePath), name === 'pipeline.md' ? 'opportunity-evidence.jsonl' : name + '.opportunities.jsonl');
}

export function evidenceKey(input) {
  if (typeof input !== 'string' || input.length > 4096) return '';
  try {
    const url = new URL(input.replace(/\\([\[\]\\])/g, '$1'));
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return '';
    return stripTrackingParams(url.href);
  } catch { return ''; }
}

function observation(job) {
  const url = evidenceKey(job.url);
  if (!url) return;
  const fields = opportunityFields(job);
  const pay = payBand(job.salary, fields.payBasis);
  if (pay?.period === 'unknown' && job.annualSalary === true) pay.period = 'year';
  const via = evidenceKey(job.sourceUrl);
  const source = field(job.source);
  const location = field(job.location, 300);
  const sourceId = field(job.externalId) || aggregatorPostingId(via || url)?.id;
  const postedAt = Number.isFinite(job.postedAt) && job.postedAt > 0 && job.postedAt < 8.64e15
    ? new Date(job.postedAt).toISOString() : undefined;
  if (!pay && !Object.keys(fields).length && !via && !job.recordSource) return;
  return { v: 1, url, source, ...(sourceId && { sourceId }), ...(postedAt && { postedAt }), ...(via && { via }), ...(location && { location }), ...(pay && { pay }), ...fields };
}

// Last observation per source. Replaying a sparse alert must not erase richer
// observations from the employer or an earlier alert.
function load(path, { forWrite = false } = {}) {
  const file = evidencePath(path);
  const state = { file, text: '', rows: new Map() };
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return state;
  if (!stat.isFile()) throw new Error('Expected a regular opportunity evidence file.');
  state.text = readFileSync(file, 'utf8');
  let invalid = 0;
  for (const line of state.text.split('\n')) {
    if (!line.trim()) continue;
    let record;
    try { record = JSON.parse(line); } catch {
      // Keep valid rows readable, but never append to a damaged file.
      if (forWrite) throw new Error('Invalid JSON in opportunity evidence. Repair the file before saving.');
      invalid++;
      continue;
    }
    if (record?.v !== 1 || !evidenceKey(record.url)) continue;
    state.rows.set(JSON.stringify([record.url, record.source]), record);
  }
  if (invalid) console.warn('Skipped malformed records in ' + basename(file) + ': ' + invalid);
  return state;
}

export function readOpportunities(pipelinePath) {
  const index = new Map();
  // When a network and an employer list the same URL, prefer the
  // employer's own pay and work terms. Keep every source attribution.
  const employer = row => /^(ashby|greenhouse|lever)(?:-api|-full)?$/i.test(row.source);
  const rows = [...load(pipelinePath).rows.values()].sort((a,b) =>
    Number(employer(a)) - Number(employer(b)) || String(a.observedAt).localeCompare(String(b.observedAt)));
  for (const row of rows) {
    const current = index.get(row.url) ?? {};
    const sources = [...new Set([...(current.sources ?? []), field(row.source)].filter(Boolean))];
    const pay = payBand(row.pay, row.pay?.basis);
    const via = evidenceKey(row.via);
    index.set(row.url, { ...current, ...opportunityFields(row), ...(pay && { pay }),
      ...(row.location && { location: field(row.location, 300) }), ...(via && { via }), sources });
  }
  return index;
}

// Only carry qualifiers across the same amounts. An unlabeled revision
// with different bounds cannot establish the total or the pay period.
function mergeBand(prior, next) {
  if (!prior || prior.min !== next.min || prior.max !== next.max) return next;
  const merged = { ...next };
  for (const key of ['currency', 'period', 'basis']) {
    if (!next[key] || next[key] === 'unknown') merged[key] = prior[key];
    else if (prior[key] && prior[key] !== 'unknown' && prior[key] !== next[key]) return next;
  }
  return merged;
}

// Caller holds the pipeline lock. Commit evidence before adding queue rows so a
// failed queue write can be retried without losing metadata or duplicating it.
export function saveOpportunities(pipelinePath, offers, atomicWrite) {
  const observations = offers.map(observation).filter(Boolean);
  if (!observations.length) return;
  const { file, text, rows } = load(pipelinePath, { forWrite: true });
  const additions = [];
  for (const row of observations) {
    const key = JSON.stringify([row.url, row.source]);
    const prior = rows.get(key);
    const { observedAt, ...previous } = prior ?? {};
    const merged = { ...previous, ...row };
    if (row.equity?.status === 'offered' && (previous.equity?.status === 'quantified' ||
        (previous.equity?.instrument && !row.equity.instrument))) merged.equity = previous.equity;
    if (row.basePay) merged.basePay = mergeBand(previous.basePay, row.basePay);
    if (row.pay) {
      merged.pay = mergeBand(previous.pay, row.pay);
      if (merged.pay.basis === 'unknown') delete merged.payBasis;
      else merged.payBasis = merged.pay.basis;
    }
    // A repeat may supply just the base or the total of a package.
    if (previous.pay?.basis === 'total' && row.pay?.basis === 'base') {
      merged.basePay = mergeBand(previous.basePay, row.pay);
      merged.pay = previous.pay;
      merged.payBasis = 'total';
    } else if (previous.pay?.basis === 'base' && row.pay?.basis === 'total' && !row.basePay) {
      merged.basePay = previous.pay;
    }
    if (JSON.stringify(previous) === JSON.stringify(merged)) continue;
    const next = { ...merged, observedAt: new Date().toISOString() };
    rows.set(key, next);
    additions.push(JSON.stringify(next));
  }
  if (additions.length) atomicWrite(file, text + (text && !text.endsWith('\n') ? '\n' : '') + additions.join('\n') + '\n');
}
