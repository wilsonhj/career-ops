// tests/talent-networks.test.mjs — talent-network application tracks.
// Run: node --test tests/talent-networks.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatTracks, isDue, orderTracks, parseTracks, STATUSES } from '../talent-networks.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

test('the shipped template parses and lists every track as not started', () => {
  const tracks = parseTracks(readFileSync(join(ROOT, 'templates', 'talent-networks.example.yml'), 'utf-8'));
  assert.ok(tracks.length >= 4);
  for (const t of tracks) assert.equal(t.status, 'not_started');
});

test('dates come back as YYYY-MM-DD strings, unquoted or quoted', () => {
  const [a, b] = parseTracks(`networks:
  - { name: A, status: applied, applied_on: 2026-12-01, follow_up_on: "2026-12-15" }
  - { name: B, status: screening }
`);
  assert.equal(a.applied_on, '2026-12-01');
  assert.equal(a.follow_up_on, '2026-12-15');
  assert.equal(b.follow_up_on, undefined);
});

test('a bad status, bad date, missing name or duplicate is an error, all named at once', () => {
  assert.throws(
    () => parseTracks(`networks:
  - { name: A, status: maybe }
  - { name: B, status: applied, follow_up_on: next week }
  - { status: applied }
  - { name: a, status: applied }
`),
    (err) => {
      assert.match(err.message, /4 problem/);
      assert.match(err.message, /status "maybe"/);
      assert.match(err.message, /follow_up_on must be a date/);
      assert.match(err.message, /"name" is required/);
      assert.match(err.message, /listed twice/);
      return true;
    },
  );
});

test('a closed track is never due; an open one is due on or after its date', () => {
  assert.equal(isDue({ name: 'A', status: 'applied', follow_up_on: '2026-12-20' }, '2026-12-20'), true);
  assert.equal(isDue({ name: 'A', status: 'applied', follow_up_on: '2026-12-21' }, '2026-12-20'), false);
  assert.equal(isDue({ name: 'A', status: 'rejected', follow_up_on: '2026-12-01' }, '2026-12-20'), false);
  assert.equal(isDue({ name: 'A', status: 'applied' }, '2026-12-20'), false);
});

test('order: due first (oldest first), then open by status, then closed', () => {
  const tracks = [
    { name: 'Closed', status: 'declined' },
    { name: 'Vetted', status: 'vetted' },
    { name: 'DueLate', status: 'screening', follow_up_on: '2026-12-10' },
    { name: 'New', status: 'not_started' },
    { name: 'DueEarly', status: 'applied', follow_up_on: '2026-12-01' },
  ];
  assert.deepEqual(orderTracks(tracks, '2026-12-20').map((t) => t.name), ['DueEarly', 'DueLate', 'New', 'Vetted', 'Closed']);
  assert.ok(STATUSES.indexOf('not_started') < STATUSES.indexOf('vetted'));
});

test('formatTracks names the due count and marks due rows', () => {
  const out = formatTracks([{ name: 'Toptal', status: 'applied', follow_up_on: '2026-12-01', next_step: 'Book the live screen' }], '2026-12-20');
  assert.match(out, /^1 follow-up\(s\) due as of 2026-12-20\./);
  assert.match(out, /DUE Toptal — applied · follow up 2026-12-01 · next: Book the live screen/);
});

const root = mkdtempSync(join(tmpdir(), 'talent-networks-'));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));

function run(...args) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('CAREER_OPS_')) delete env[key];
  env.CAREER_OPS_ROOT = root;
  return spawnSync(process.execPath, [join(ROOT, 'talent-networks.mjs'), ...args], { cwd: root, encoding: 'utf-8', env, timeout: 60_000 });
}

test('CLI: with no file it points at the template and exits 0', () => {
  const r = run();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Copy templates[\\/]talent-networks\.example\.yml/);
});

test('CLI: --due --json --today reads the user file and lists only due tracks', () => {
  mkdirSync(join(root, 'data'), { recursive: true });
  copyFileSync(join(ROOT, 'templates', 'talent-networks.example.yml'), join(root, 'data', 'talent-networks.yml'));
  writeFileSync(join(root, 'data', 'talent-networks.yml'), `networks:
  - { name: Toptal, status: applied, follow_up_on: 2027-01-02 }
  - { name: Arc.dev, status: screening, follow_up_on: 2027-01-09 }
`);
  const r = run('--due', '--json', '--today', '2027-01-05');
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.today, '2027-01-05');
  assert.deepEqual(out.networks.map((n) => n.name), ['Toptal']);
  assert.equal(out.networks[0].due, true);
});

test('CLI: a malformed --today is a usage error', () => {
  const r = run('--today', '5 Jan');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /--today must be a date/);
});

test('CLI: an invalid file exits 1 and names the problem', () => {
  writeFileSync(join(root, 'data', 'talent-networks.yml'), 'networks:\n  - { name: X, status: lost }\n');
  const r = run();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /status "lost"/);
});
