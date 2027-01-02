import { parseCompText } from './comp-fields.mjs';
import { htmlToLines } from '../providers/_html-to-text.mjs';
import { parseEquity, payBand } from './opportunity-evidence.mjs';

// A card may list both base and total. Never add options, bonuses or OTE
// to salary. Multiple amounts for the same basis need a human tier match.
export function payFromCard(lines) {
  const info = {};
  const bands = new Map();
  for (const line of lines) {
    if (typeof line !== 'string' || line.length > 500) continue;
    const equity = parseEquity(line);
    if (equity) info.equity = equity;
    const cash = line.split(/[•·]/)[0].trim();
    if (!/^(?:(?:annual )?(?:base |total )?(?:salary|base|pay|compensation|comp|ote|tc)\s*:?\s*)?(?:USD\s*|US)?[$€£]\s*\d/i.test(cash)) continue;
    if (/estimated|\/mo\b|\bmonthly\b|\bper month\b/i.test(cash)) continue;
    if (/\b(?:bonus|commission|stock|equity|options|RSUs?)\b/i.test(cash) &&
        !/\b(?:base|salary|total comp(?:ensation)?|tc|ote)\b/i.test(cash)) continue;
    const pay = parseCompText(cash);
    if (!pay || (pay.statedPeriod && pay.statedPeriod !== 'year') || pay.bands > 1 || pay.period !== 'year') continue;
    const annual = /\/\s*(year|yr)\b|\b(annual|annually|per year|yearly)\b/i.test(cash);
    const salary = { ...(!pay.upTo && { min: pay.min }), ...(!pay.floorOnly && { max: pay.max }),
      currency: pay.currency, ...(annual && { period: 'year' }) };
    const basis = pay.type === 'base' && !/\b(?:base|salary)\b/i.test(cash) ? 'unknown' : pay.type;
    // Identical quotes can repeat. Once amounts conflict, keep the basis ambiguous.
    const prior = bands.get(basis);
    if (prior === undefined) bands.set(basis, salary);
    else if (prior && (prior.min !== salary.min || prior.max !== salary.max ||
        prior.currency !== salary.currency || prior.period !== salary.period)) bands.set(basis, null);
  }
  for (const basis of ['total', 'base', 'ote', 'unknown']) {
    if (!bands.get(basis)) continue;
    info.salary = bands.get(basis);
    if (basis !== 'unknown') info.payBasis = basis;
    if (basis === 'total' && bands.get('base')) info.basePay = payBand(bands.get('base'), 'base');
    break;
  }
  return info;
}

// Restrict inference from a full description to short, explicitly labeled
// lines. Structured location/level tiers always take precedence.
export function enrichPostingTerms(job) {
  if (typeof job?.description !== 'string' || !job.description) return job;
  const text = htmlToLines(job.description.slice(0, 80000));
  const lines = text.split(/\r?\n/).map(s => s.trim()).filter(s => s.length && s.length <= 400);
  const bands = lines.filter(s => /^(?:annual )?(?:base salary|total compensation)\s*:?\s*(?:USD\s*)?[$€£]\s*\d/i.test(s));
  if (bands.length && !job.payTiers?.length) {
    const info = payFromCard(bands);
    if (info.salary?.period === 'year') {
      if (info.payBasis === 'total' && job.payBasis === 'base' && job.salary) {
        info.basePay = payBand(job.salary, 'base');
        Object.assign(job, info);
      } else if (!job.salary || !job.payBasis) Object.assign(job, info);
    }
  }
  if (!job.equity && !job.payTiers?.length) {
    const equityLines = lines.filter(s => /^(?:equity\s*:|no equity\b|offers equity\b|stock options\b|RSUs?\b)/i.test(s));
    if (equityLines.length === 1) {
      const equity = parseEquity(equityLines[0]);
      if (equity) job.equity = equity;
    }
  }
  if (/\b(?:travel required\b|requires? (?:up to )?[1-9]\d?% travel\b|travel (?:up to )?[1-9]\d?%|weekly (?:customer|office) visits\b)/i.test(text.replace(/\bno travel required\b/gi, ''))) job.requiresTravel = true;
  if (/\b(?:must (?:be based|reside|live) in|only (?:hiring|available) in|eligible states|excluding residents of|must (?:work|overlap) (?:in|with)|required time[- ]?zone)\b/i.test(text)) job.regionRestricted = true;
  return job;
}
