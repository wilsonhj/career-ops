// Pure ranking for the opt-in US remote AI search. The shortlisting decision
// stays separate from the candidate's 0–5 evaluation and any saved rank.
export function opportunityPreference(profile, floor) {
  const c = profile?.compensation;
  if (c?.remote_ai_priority !== true || c.currency !== 'USD' || !(floor > 0) ||
      !Number.isFinite(c.target_min) || c.target_min < floor) return null;
  return { floor, target: c.target_min, tier: typeof c.pay_tier === 'string' ? c.pay_tier.trim() : '' };
}

function remoteStatus(title, location, evidence) {
  const text = [location, evidence.location, title].filter(Boolean).join(' · ')
    .replace(/\bno travel[- ]required\b/gi, '');
  if (['onsite','hybrid'].includes(evidence.workplaceType) ||
      /\b(hybrid|on[- ]?site|in[- ]office|no remote|not remote|remote[- ]friendly|travel[- ]required)\b/i.test(text) ||
      evidence.requiresTravel) return 'Travel or office';
  if (!/\bremote\b/i.test(text) && evidence.workplaceType !== 'remote') return 'Check work mode';
  if (evidence.regionRestricted) return 'Check eligible region';
  const eligible = evidence.eligibleCountries;
  if (eligible?.length && !eligible.some(c => /^(?:united states(?: of america)?|usa?|u\.s\.)$/i.test(c))) return 'Check eligible region';
  const region = [location, evidence.location, ...(eligible || [])].join(' ');
  const us = /\b(?:united states\b|usa\b|u\.s\.)/i.test(region) || /\bUS\b/.test(region) || /^(?:remote[,\s(-]+)?us\b/i.test(region);
  const other = /\b(?:uk|united kingdom|latam|emea|apac|europe|canada|india|australia|germany|france|brazil|mexico|singapore)\b/i;
  if (/\b(?:outside|except|excluding|non[- ])\s*(?:the )?(?:us|usa|united states)\b/i.test(text)) return 'Outside US';
  if (other.test(text)) return us ? 'Check eligible region' : 'Outside US';
  if (/\b(?:time[- ]?zones?|[ECMP][SD]?T hours|overlap required|eligible states)\b/i.test(text)) return 'Check eligible region';
  if (/\b(?:except|exclud(?:es|ing)|restricted to|only in|based in|must reside|within \d+ miles)\b/i.test(text)) return 'Check eligible region';
  return us ? 'US remote' : 'Check eligible region';
}

function roleMatch(title) {
  if (/\b(?:sales|GTM|account executive|recruiter|intern|junior|marketing|support engineer|manager|head of|director|strategist)\b/i.test(title)) return false;
  if (/^FDE\b/.test(title)) return true;
  return /\b(?:engineers?|engineering|architects?|technical staff|developers?)\b/i.test(title) &&
    /\b(?:AI|artificial intelligence|ML|LLMs?|agents?|agentic|machine learning|inference|evals?|generative AI|GenAI|forward[- ]deployed|FDE)\b/i.test(title);
}

function money(n, currency) {
  if (currency === 'USD') return '$' + (n % 1000 === 0 ? (n / 1000) + 'K' : n.toLocaleString('en-US'));
  return n.toLocaleString('en-US') + (currency ? ' ' + currency : '');
}

export function formatBand(band) {
  if (!band || !(band.min || band.max)) return '';
  const low = band.min && money(band.min, band.currency);
  const high = band.max && money(band.max, band.currency);
  const value = low && high ? low === high ? low : low + '–' + high : low ? 'From ' + low : 'Up to ' + high;
  const period = band.period === 'unknown' ? '(period unclear)' : 'per ' + band.period;
  return [value, band.basis === 'unknown' ? 'pay' : band.basis, period].join(' ');
}

export function equityLabel(equity) {
  if (equity?.status === 'none') return 'No equity';
  if (equity?.status === 'offered') {
    if (equity.instrument === 'RSUs') return 'RSUs offered';
    if (equity.instrument === 'options') return 'Stock options offered';
    return 'Equity offered';
  }
  if (equity?.status !== 'quantified') return 'Equity undisclosed';
  return equity.minPct + '%' + (equity.maxPct === equity.minPct ? '' : '–' + equity.maxPct + '%') + ' equity';
}

export function opportunityDecision(posting, preference) {
  if (!preference) return null;
  const title = String(posting.title || posting.role || '');
  const evidence = posting.evidence ?? {};
  const mode = remoteStatus(title, posting.location, evidence);
  const tiers = evidence.payTiers || [];
  const matches = tiers.filter(t => preference.tier && t.label === preference.tier);
  const tier = matches.length === 1 ? matches[0] : tiers.length === 1 && !preference.tier ? tiers[0] : null;
  const ambiguous = tiers.length > 0 && !tier;
  const pay = tiers.length ? tier?.pay : evidence.pay;
  const equity = tiers.length ? tier?.equity : evidence.equity;
  const comparable = pay?.currency === 'USD' && pay.period === 'year' && ['base','total'].includes(pay.basis);
  const lower = comparable ? pay.min ?? 0 : 0;
  let priority = 2;
  let why = 'Confirm annual total pay';
  if (!roleMatch(title)) { priority = 3; why = 'Check AI engineering scope'; }
  else if (['Travel or office','Outside US'].includes(mode)) { priority = 3; why = 'Outside remote preference'; }
  else if (comparable && pay.basis === 'total' && pay.max < preference.floor) { priority = 3; why = 'Total below floor'; }
  else if (mode !== 'US remote') why = 'Confirm US remote eligibility';
  else if (ambiguous) why = 'Confirm applicable pay tier';
  else if (lower >= preference.target) { priority = 0; why = 'Meets target'; }
  else if (lower >= preference.floor) { priority = 1; why = 'Meets floor'; }
  // Old pipeline rows have only the scanner's annualized cell. A range
  // can break a tie, but never proves the basis, period or applicable zone.
  const legacy = !pay && !tiers.length && /^(\d+)-(\d+) USD$/.exec(posting.pay || posting.compensation || '');
  const hint = legacy && Number(legacy[1]) <= Number(legacy[2]) ? Number(legacy[1]) : 0;
  const remoteRank = mode === 'US remote' ? 2 : mode === 'Check eligible region' ? 1 : 0;
  const label = ['Priority','Competitive','Clarify','Secondary'][priority];
  const band = ambiguous ? 'Multiple or unmatched pay tiers' : formatBand(pay) || posting.pay || posting.compensation || 'Pay undisclosed';
  const ownership = ambiguous ? 'Check equity by tier' : equityLabel(equity);
  const base = !tiers.length && pay?.basis === 'total' && formatBand(evidence.basePay);
  const detail = [mode, band, base, ownership, tier?.bonus && 'Bonus offered', why].filter(Boolean).join(' · ');
  const equityRank = { quantified: 3, offered: 2, none: 0 }[equity?.status] ?? 1;
  const question = priority === 3 ? '' : mode !== 'US remote' ? 'Which states and time zones are eligible for remote work?'
    : ambiguous ? 'Which level and pay tier apply to my location?'
    : priority === 2 ? 'What is the annual total compensation range for my location?'
    : equity?.status === 'quantified' ? 'Is that fully diluted ownership, and what is the vesting schedule?'
    : equity?.status === 'none' ? 'What portion of the package is guaranteed?'
    : 'What grant type, amount and vesting schedule come with this role?';
  return { priority, label, detail, question, lower, hint, remoteRank, equityRank, tiers: tiers.map(t =>
    [t.label || 'Unlabeled tier', formatBand(t.pay), equityLabel(t.equity), t.bonus && 'Bonus offered'].filter(Boolean).join(' · ')) };
}

export function compareOpportunity(a, b) {
  if (!a || !b) return 0;
  return a.priority - b.priority || b.remoteRank - a.remoteRank ||
    b.equityRank - a.equityRank || b.lower - a.lower || b.hint - a.hint;
}
