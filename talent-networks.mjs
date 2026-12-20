#!/usr/bin/env node
// @ts-check
//
// talent-networks.mjs: track vetted talent networks (Toptal, A.Team,
// Braintrust, Arc.dev, Turing and the like) as one-time application tracks.
//
// These networks are not job sources the scanner can read: each one sits
// behind an account and a vetting process, which the Source Indexing Policy
// (CONTRIBUTING.md, rule 6) treats as a stop for a provider. What a candidate
// needs from them is different anyway: apply once, pass the vetting, keep the
// profile current, and follow up. This script reads the user's own list,
// data/talent-networks.yml, and says where each track stands and what is due.
// It never signs in, applies or contacts anyone, and reads no network's site.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as yaml from 'js-yaml';
import { flagValue, hasFlag, validateFlags } from './lib/cli-flags.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { getCareerOpsRoot } from './path-resolver.mjs';

const USAGE = `Track vetted talent networks as one-time application tracks.

  node talent-networks.mjs                 # status of every track, due items first
  node talent-networks.mjs --due           # only tracks with a follow-up due
  node talent-networks.mjs --today 2027-01-05
  node talent-networks.mjs --json

Reads data/talent-networks.yml under your data root. Start from
templates/talent-networks.example.yml. Nothing is sent anywhere.
`;

export const TALENT_NETWORKS_FILE = join('data', 'talent-networks.yml');
export const TEMPLATE_FILE = join('templates', 'talent-networks.example.yml');

/** Statuses in the order a track moves through them. */
export const STATUSES = Object.freeze([
  'not_started',
  'applied',
  'screening',
  'vetted',
  'active',
  'paused',
  'declined',
  'rejected',
]);

/** Statuses that need nothing more from the candidate. */
const CLOSED = new Set(['declined', 'rejected']);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * @typedef {object} Track
 * @property {string} name
 * @property {string} status
 * @property {string} [url]
 * @property {string} [kind]
 * @property {string} [applied_on]
 * @property {string} [follow_up_on]
 * @property {string} [next_step]
 * @property {string} [notes]
 */

/**
 * A YAML date may arrive as a Date object; keep only YYYY-MM-DD strings.
 * @param {unknown} v
 * @returns {string | undefined}
 */
function asDate(v) {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  if (typeof v === 'string' && DATE_RE.test(v.trim())) return v.trim();
  return undefined;
}

/**
 * Parse and validate the file's text. Throws with every problem named, so a
 * typo in one track is never read as "nothing due".
 * @param {string} text
 * @returns {Track[]}
 */
export function parseTracks(text) {
  const doc = yaml.load(text, { schema: yaml.JSON_SCHEMA }) ?? {};
  if (typeof doc !== 'object' || Array.isArray(doc)) {
    throw new Error('talent-networks.yml: expected a mapping with a "networks:" list');
  }
  const raw = /** @type {Record<string, unknown>} */ (doc).networks ?? [];
  if (!Array.isArray(raw)) throw new Error('talent-networks.yml: "networks" must be a list');

  /** @type {string[]} */
  const problems = [];
  /** @type {Track[]} */
  const tracks = [];
  const seen = new Set();
  raw.forEach((entry, i) => {
    const where = `networks[${i}]`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      problems.push(`${where}: expected a mapping`);
      return;
    }
    const e = /** @type {Record<string, unknown>} */ (entry);
    const name = typeof e.name === 'string' ? e.name.trim() : '';
    if (!name) problems.push(`${where}: "name" is required`);
    const key = name.toLowerCase();
    if (name && seen.has(key)) problems.push(`${where}: "${name}" is listed twice`);
    seen.add(key);
    const status = typeof e.status === 'string' ? e.status.trim() : 'not_started';
    if (!STATUSES.includes(status)) {
      problems.push(`${where} (${name || '?'}): status "${status}" is not one of ${STATUSES.join(', ')}`);
    }
    for (const field of ['applied_on', 'follow_up_on']) {
      if (e[field] !== undefined && e[field] !== null && e[field] !== '' && !asDate(e[field])) {
        problems.push(`${where} (${name || '?'}): ${field} must be a date written YYYY-MM-DD`);
      }
    }
    /** @type {Track} */
    const t = { name, status };
    for (const field of ['url', 'kind', 'next_step', 'notes']) {
      if (typeof e[field] === 'string' && e[field].trim()) t[field] = e[field].trim();
    }
    const applied = asDate(e.applied_on);
    if (applied) t.applied_on = applied;
    const follow = asDate(e.follow_up_on);
    if (follow) t.follow_up_on = follow;
    tracks.push(t);
  });
  if (problems.length) throw new Error(`talent-networks.yml has ${problems.length} problem(s):\n  - ${problems.join('\n  - ')}`);
  return tracks;
}

/**
 * Whether a track has a follow-up on or before `today`. A closed track is
 * never due.
 * @param {Track} t
 * @param {string} today YYYY-MM-DD
 */
export function isDue(t, today) {
  if (CLOSED.has(t.status)) return false;
  return Boolean(t.follow_up_on && t.follow_up_on <= today);
}

/**
 * Due tracks first (oldest follow-up first), then open tracks in status
 * order, then closed ones. Stable within a group.
 * @param {Track[]} tracks
 * @param {string} today
 */
export function orderTracks(tracks, today) {
  const rank = (t) => (isDue(t, today) ? 0 : CLOSED.has(t.status) ? 2 : 1);
  return tracks
    .map((t, i) => ({ t, i }))
    .sort((a, b) => {
      const r = rank(a.t) - rank(b.t);
      if (r) return r;
      if (rank(a.t) === 0) return (a.t.follow_up_on ?? '').localeCompare(b.t.follow_up_on ?? '') || a.i - b.i;
      if (rank(a.t) === 1) return STATUSES.indexOf(a.t.status) - STATUSES.indexOf(b.t.status) || a.i - b.i;
      return a.i - b.i;
    })
    .map(({ t }) => t);
}

/**
 * @param {Track[]} tracks
 * @param {string} today
 */
export function formatTracks(tracks, today) {
  if (!tracks.length) return 'No talent networks listed yet.';
  const lines = [];
  const due = tracks.filter((t) => isDue(t, today)).length;
  lines.push(due ? `${due} follow-up(s) due as of ${today}.` : `Nothing due as of ${today}.`);
  for (const t of orderTracks(tracks, today)) {
    const flag = isDue(t, today) ? 'DUE ' : '    ';
    const when = t.follow_up_on ? ` · follow up ${t.follow_up_on}` : '';
    const next = t.next_step ? ` · next: ${t.next_step}` : '';
    lines.push(`${flag}${t.name} — ${t.status}${when}${next}`);
  }
  return lines.join('\n');
}

function todayLocal() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

async function main() {
  const args = process.argv.slice(2);
  validateFlags(args, ['--due', '--json', '--today', '--help', '-h'], USAGE, {
    valueFlags: ['--today'],
    requireOperand: true,
  });
  const today = flagValue(args, '--today') ?? todayLocal();
  if (!DATE_RE.test(today)) {
    console.error('Error: --today must be a date written YYYY-MM-DD');
    process.exit(1);
  }
  const root = getCareerOpsRoot();
  const file = join(root, TALENT_NETWORKS_FILE);
  if (!existsSync(file)) {
    console.log(`No ${TALENT_NETWORKS_FILE} yet. Copy ${TEMPLATE_FILE} there and edit it.`);
    return;
  }
  let tracks = parseTracks(readFileSync(file, 'utf-8'));
  if (hasFlag(args, '--due')) tracks = tracks.filter((t) => isDue(t, today));
  if (hasFlag(args, '--json')) {
    const ordered = orderTracks(tracks, today).map((t) => ({ ...t, due: isDue(t, today) }));
    console.log(JSON.stringify({ today, networks: ordered }, null, 2));
    return;
  }
  console.log(formatTracks(tracks, today));
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
