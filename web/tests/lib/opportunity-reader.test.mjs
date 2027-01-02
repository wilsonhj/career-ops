import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { loadOpportunityReader } from "../../src/lib/core/opportunity-reader.mjs";

test("the reader loads observations from a separate data root without the web resolver", async t => {
  const root = mkdtempSync(join(tmpdir(), "opportunity-reader-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const previous = process.env.CAREER_OPS_CODE_ROOT;
  process.env.CAREER_OPS_CODE_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
  t.after(() => {
    if (previous === undefined) delete process.env.CAREER_OPS_CODE_ROOT;
    else process.env.CAREER_OPS_CODE_ROOT = previous;
  });
  mkdirSync(join(root, "data"));
  const url = "https://example.org/jobs/123";
  writeFileSync(join(root, "data/opportunity-evidence.jsonl"), JSON.stringify({
    v: 1, url, source: "fixture", equity: { status: "none" },
  }) + "\n{truncated");
  const warnings = [];
  t.mock.method(console, "warn", message => warnings.push(message));
  const read = await loadOpportunityReader(root);
  assert.equal(read(url + "?utm_source=email").equity.status, "none");
  assert.equal(read(url + "4"), undefined);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /opportunity-evidence.jsonl/);
  assert.doesNotMatch(warnings[0], /truncated/);
});
