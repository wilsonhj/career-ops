import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { appendToPipeline, buildSalaryFilter } from '../scan.mjs';
import { enrichPostingTerms, payFromCard } from '../lib/posting-terms.mjs';
import { leverSalary } from '../providers/lever.mjs';
import { passesFilters, filterFingerprints, changedFilterKeys } from '../scan-ats-full.mjs';
import { admitPluginJobs } from '../plugins.mjs';
import { readOpportunities, evidencePath, parseEquity } from '../lib/opportunity-evidence.mjs';
import { planJobImport, alertOffers, emailJobCards } from '../lib/market-alerts.mjs';
import { fitTargetsFromProfile, scorePosting, rankOffers, orderInbox } from '../lib/inbox-rank.mjs';
import { shortlist } from '../rank-pipeline.mjs';
import { ashbyEvidence } from '../providers/ashby.mjs';
import nextplay from '../plugins/nextplay/index.mjs';
const web = existsSync(new URL('../web/', import.meta.url)) ? await import('../web/src/lib/core/inbox-rank.mjs') : null;

const root = new URL('../', import.meta.url);
const profile = { target_roles: { primary: ['Lead AI Software Engineer'] },
  location: { country: 'United States', remote: true },
  compensation: { currency: 'USD', minimum: '$200K total compensation', target_min: 300000, remote_ai_priority: true } };
const targets = fitTargetsFromProfile(profile);
const config = { salary_filter: { min: 200000, currency: 'USD', basis: 'total' } };
const salary = { min: 175000, max: 195000, currency: 'USD', period: 'year' };
const base = { title: 'Lead AI Software Engineer', company: 'Example', location: 'Remote (US)', url: 'https://example.org/1' };
const alert = [
  'Lead AI Software Engineer', 'Demo', 'Remote (US)', '$175k – $195k • 0.1% – 0.5%', 'https://wellfound.com/jobs/12345-engineer?utm_source=alert',
  '', 'Staff ML Systems Engineer', 'Two', 'United States (Remote)', 'Total compensation: $315K – $410K / year', 'Equity: 0.2% – 0.4%',
  'https://www.linkedin.com/comm/jobs/view/123456789?trk=test',
  '', 'AI Product Engineer', 'Three', 'Remote (US)', 'Base salary: $205k - $240k / year',
  'https://www.ycombinator.com/companies/three/jobs/abc1234-engineer',
].join('\n');

function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(), 'remote-ai-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir,'data')); mkdirSync(join(dir,'config'));
  writeFileSync(join(dir,'config/profile.yml'), JSON.stringify(profile));
  return dir;
}

test('total mode vetoes only comparable annual totals, retaining base, unknown and partial pay', () => {
  const gate = buildSalaryFilter(config.salary_filter);
  for (const payBasis of ['base','ote',undefined]) assert.equal(gate(salary,{ payBasis }),true);
  assert.equal(gate(salary,{ payBasis:'total' }),false);
  for (const change of [{ max:undefined },{ max:200000 },{ period:'hour' },{ currency:'CAD' },{currency:''}]) {
    assert.equal(gate({ ...salary, ...change }, { payBasis:'total' }),true);
  }
  assert.equal(buildSalaryFilter({ min:200000, currency:'USD' })(salary),false);
  assert.equal(gate({ ...salary, min:undefined }, { payBasis:'total' }),false);
  assert.equal(gate(salary, { payBasis:'total', payTiers:[{},{}] }),true);
});

test('plugin preserves structured job fields and applies the same floor only to job postings', () => {
  const options = { id:'test', jobPostings:true, config, gateOptions:{ seen:new Set(), blacklist:new Map() } };
  const offer = { ...base, workplaceType:'remote', salary, equity:{ minPct:0.1, maxPct:0.6 }, payBasis:'base' };
  const result = admitPluginJobs([offer],options);
  assert.equal(result.jobs[0].equity.status,'quantified');
  assert.equal(result.jobs[0].workplaceType,'remote');
  const low = { ...offer, url:'https://example.org/2', payBasis:'total' };
  assert.equal(admitPluginJobs([low],options).counts.salary,1);
  assert.equal(admitPluginJobs([{...low,url:'https://example.org/3'}],{...options, jobPostings:false}).jobs.length,1);
});

test('equity is neither bonus nor cash, and absent differs from explicitly none', () => {
  assert.deepEqual(parseEquity('$210k – $250k • 0.1% – 0.5%'), {status:'quantified',minPct:0.1,maxPct:0.5});
  assert.equal(parseEquity('$210k – $250k • No equity').status,'none');
  assert.equal(parseEquity('$210k – $250k • 10% bonus'),undefined);
  assert.equal(parseEquity('Equity: 1% – 0.1%'),undefined);
  assert.equal(parseEquity('Equity: 101%'),undefined);
  assert.equal(parseEquity('Offers equity').status,'offered');
});

test('Ashby zones preserve associated equity, never combining pay across levels', () => {
  const zone = (title, minValue, share) => ({title,components:[
    {compensationType:'Salary', minValue, maxValue:minValue+40000, interval:'1 YEAR', currencyCode:'USD'},
    {compensationType:'EquityPercentage', minValue:share, maxValue:share+0.1},
    {compensationType:'Bonus', minValue:10000}
  ]});
  const data = ashbyEvidence({compensation:{compensationTiers:[zone('A',320000,0.2),zone('B',170000,1)]}});
  assert.equal(data.payTiers.length,2);
  assert.equal(data.payTiers[0].bonus,true);
  assert.equal(data.payTiers[1].equity.minPct,1);
  assert.equal(data.equity,undefined);
  const job = {...base,evidence:data};
  assert.equal(scorePosting(job, targets).opportunity.label,'Clarify');
  const pref = {...targets,preference:{...targets.preference,tier:'A'}};
  assert.equal(scorePosting(job,pref).opportunity.label,'Priority');
  assert.match(scorePosting(job,pref).opportunity.detail,/0.2%/);
});

test('multi-board import limits links, removes tracking, retains per-card pay and separates sources', () => {
  const raw = alert + '\nhttps://wellfound.com.evil.example/jobs/9999-no\nhttps://wellfound.com@evil.example/jobs/1-name\nhttps://wellfound.com/jobs/12345-different\nhttps://www.ycombinator.com/jobs';
  const plan = planJobImport(raw,'');
  assert.equal(plan.found,3);
  const rows = alertOffers(plan.added,raw);
  assert.equal(rows[0].salary.min,315000);
  assert.equal(rows[0].location,'United States (Remote)');
  assert.equal(rows[0].equity.maxPct,0.4);
  assert.equal(rows[1].equity.maxPct,0.5);
  assert.equal(rows[1].url,'https://wellfound.com/jobs/12345-engineer');
  assert.equal(rows[2].salary.min,205000);
  assert.equal(planJobImport(raw,rows.map(j=>j.url).join('\n')).added.length,0);
  assert.equal(emailJobCards(alert).length,3);
  assert.equal(planJobImport('https://nextplay.so/jobs/test-123','').added.length,1);
});

test('exact URL enrichment is idempotent and pipeline lanes stay isolated', async t => {
  const dir = sandbox(t);
  const path = join(dir,'data/pipeline.md');
  const opts = {pipelinePath:path,scanHistoryPath:join(dir,'data/scan-history.tsv'),historyPolicy:{}};
  const first = {...base,source:'feed',salary,payBasis:'base'};
  assert.equal(await appendToPipeline([first],opts),1);
  const rich = {...first,equity:{status:'offered'},sourceUrl:'https://speedrun-talent-network.com/jobs/1?utm_source=alert'};
  assert.equal(await appendToPipeline([rich],opts),0);
  assert.equal(await appendToPipeline([rich],opts),0);
  const info = readOpportunities(path).get(base.url);
  assert.equal(info.equity.status,'offered');
  assert.equal(info.via,'https://speedrun-talent-network.com/jobs/1');
  assert.equal(readFileSync(evidencePath(path),'utf8').trim().split('\n').length,2);
  assert.equal(readOpportunities(join(dir,'data/saved.md')).size,0);
  assert.equal(shortlist(readFileSync(path,'utf8'), profile, readOpportunities(path)).length,1);
});

test('dashboard, CLI, and what’s new prioritize eligible AI jobs before stamps and recency', {skip: !web}, () => {
  assert.deepEqual(readFileSync(new URL('lib/opportunity-policy.mjs',root)),readFileSync(new URL('web/src/lib/core/opportunity-policy.mjs',root)));
  const evidence = { pay:{...salary, basis:'base',min:301000,max:350000} };
  const cases = [
    { ...base, location:'United States (Hybrid)', evidence, rankStamp:'5/5 — old' },
    { ...base, location:'UK (Remote)', evidence },
    { ...base, location:'Remote', evidence },
    { ...base, evidence:{pay:{...salary,basis:'base'}} },
    { ...base, evidence, title:'AI Sales Engineer' },
    { ...base, evidence, rankStamp:'1/5 — old' },
    { ...base, evidence:{ ...evidence, equity:{status:'offered'} } },
  ].map((row,i)=>({...row,url:base.url+i}));
  const ranked = cases.map(row=>({...row,fit:scorePosting(row,targets)}));
  assert.deepEqual(ranked.map(r=>r.fit.opportunity.priority),[3,3,2,2,3,0,0]);
  assert.equal(orderInbox(ranked)[0].url,cases[6].url);
  assert.equal(orderInbox(ranked,'newest')[0].url,cases[0].url);
  assert.deepEqual(rankOffers(cases,targets,2),web.rankOffers(cases,targets,2));
  assert.equal(web.rankOffers(cases,targets,1)[0].url,cases[6].url);
});

test('Next Play uses one read-only search with a scoped session and capped result count', async () => {
  const calls = [];
  const ctx = {env:{NEXTPLAY_ACCESS_TOKEN:'fixture'},fetch:async(url,init)=>{
    assert.equal(url,'https://nextplay.so/mcp');
    const req = JSON.parse(init.body);
    calls.push(req.method);
    assert.equal(init.headers.Authorization,'Bearer fixture');
    if(req.id===1) return Response.json({id:1,result:{protocolVersion:'2025-06-18'}},{headers:{'mcp-session-id':'example'}});
    assert.equal(init.headers['Mcp-Session-Id'],'example');
    if(!req.id) return new Response(null,{status:202});
    if(req.id===2) return Response.json({id:2,result:{tools:[{name:'search_jobs',inputSchema:{properties:{query:{type:'string'},limit:{type:'integer'}}}}]}});
    assert.deepEqual(req.params,{name:'search_jobs',arguments:{query:'AI',limit:10}});
    return Response.json({id:3,result:{structuredContent:{jobs:[base,{...base,url:'javascript:alert(1)'}]}}});
  }};
  const results = await nextplay.search('AI',ctx);
  assert.deepEqual(calls,['initialize','notifications/initialized','tools/list','tools/call']);
  assert.equal(results.length,1);
  assert.equal(results[0].url,base.url);
});

test('real CLI import, replay, and local shortlist operate on isolated files', t => {
  const dir = sandbox(t);
  const run = (file,args) => JSON.parse(execFileSync(process.execPath,[file,...args],{cwd:root,encoding:'utf8',input:alert,
    env:{PATH:process.env.PATH,HOME:dir,CAREER_OPS_ROOT:dir}}));
  assert.equal(run('linkedin-import.mjs',['--json','--dry-run']).added,3);
  assert.equal(run('linkedin-import.mjs',['--json']).added,3);
  assert.equal(run('linkedin-import.mjs',['--json']).added,0);
  const rows = run('rank-pipeline.mjs',['--opportunities','--connections']);
  assert.deepEqual(rows.map(r=>r.fit.opportunity.label),['Priority','Competitive','Clarify']);
  assert.equal(rows[0].referrals.count,null);
  assert.equal(readFileSync(join(dir,'data/opportunity-evidence.jsonl'),'utf8').trim().split('\n').length,3);
});

test('employer descriptions preserve separately stated base and annual total in full ATS scans', async t => {
  const opts = { titleFilter: () => true, locationFilter: () => true, salaryFilter: buildSalaryFilter(config.salary_filter) };
  const job = { ...base, description: 'Annual base salary: $220K - $250K\nAnnual total compensation: $315K - $450K\nEquity: 0.15% – 0.35%\nNo travel required' };
  assert.equal(passesFilters(job, opts), true);
  assert.equal(job.payBasis, 'total');
  assert.equal(job.salary.min, 315000);
  assert.equal(job.basePay.min, 220000);
  assert.equal(job.equity.maxPct, 0.35);
  assert.equal(job.requiresTravel, undefined);
  const low = { ...base, description: 'Total compensation: $150K – $195K per year' };
  assert.equal(passesFilters(low, opts), false);
  const changed = changedFilterKeys({filters: filterFingerprints(config)}, filterFingerprints({}));
  assert.ok(changed.includes('salary_filter'));
  const dir = sandbox(t);
  const path = join(dir,'data/pipeline.md');
  const settings = {pipelinePath:path,scanHistoryPath:join(dir,'data/scan-history.tsv'),historyPolicy:{}};
  await appendToPipeline([job],settings);
  await appendToPipeline([], {...settings, enrichOnly:[{...base, salary, payBasis:'base'}]});
  const record = readOpportunities(path).get(base.url);
  assert.equal(record.pay.min,315000);
  assert.equal(record.basePay.min,175000);
  assert.match(scorePosting({...base,evidence:record},targets).opportunity.detail, /total per year.*base per year.*0.15%/);
});

test('stock, a one-sided ceiling, ambiguous zones and a variable-pay quote cannot prove a guaranteed floor', () => {
  assert.equal(parseEquity('Equity: 0%').status,'none');
  assert.equal(parseEquity('Equity: 0% – 0.25%').maxPct,0.25);
  assert.equal(payFromCard(['$420K/year in stock options']).salary,undefined);
  assert.equal(payFromCard(['OTE: $400K - $500K per year']).payBasis,'ote');
  assert.equal(payFromCard(['$400K - $500K per year']).payBasis,undefined);
  assert.equal(enrichPostingTerms({description:'Base salary: $310K per year\nBase salary: $175K per year'}).salary,undefined);
  const ceiling = leverSalary({salaryRange:{max:450000,interval:'per-year-salary',currency:'USD'}});
  assert.deepEqual(ceiling.posted,{max:450000});
  assert.equal(ceiling.period,'year');
  const pay = { ...ceiling.posted, period:ceiling.period, currency:'USD', basis:'base' };
  const fit = scorePosting({...base,evidence:{pay}},targets).opportunity;
  assert.equal(fit.label,'Clarify');
  assert.match(fit.detail,/Up to \$450K/);
});

test('remote restrictions, adjacent roles and ambiguous legacy figures cannot displace an eligible role', () => {
  const pay = {min:310000,max:420000,period:'year',basis:'base',currency:'USD'};
  const fit = props => scorePosting({...base, evidence:{pay}, ...props},targets).opportunity;
  for (const title of ['Forward Deployed Data Scientist', 'Commercial Sales AI Architect','Senior Manager, Applied AI Engineering']) {
    assert.equal(fit({title}).label,'Secondary');
  }
  assert.equal(fit({evidence:enrichPostingTerms({pay,description:'Travel up to 25%.'})}).label,'Secondary');
  assert.equal(fit({evidence:enrichPostingTerms({pay,description:'Must reside in Arizona.'})}).label,'Clarify');
  assert.equal(fit({location:'Come join us, remote'}).label,'Clarify');
  const rows = ['200000-300000 USD','380000-400000 USD','450000-500000 USD'].map((pay,i) => ({
    ...base,pay,url:base.url+i,location:i===2?'San Francisco':'US Remote'
  }));
  assert.equal(fit({pay:rows[2].pay,evidence:{}}).label,'Clarify');
  assert.equal(rankOffers(rows,targets,1)[0].url, rows[1].url);
  assert.equal(fitTargetsFromProfile({compensation:{currency:'USD', minimum:200000}}).preference,undefined);
});

test('Next Play handles explicit structured compensation and an unavailable grant',async () => {
  const { nextPlayJob } = await import('../plugins/nextplay/index.mjs');
  const raw = {...base, compensation:{...salary,basis:'total'}, equity:{minPct:0.1,maxPct:0.3}};
  assert.equal(nextPlayJob(raw).salary.max,195000);
  assert.equal(nextPlayJob(raw).equity.status,'quantified');
  await assert.rejects(nextplay.search('AI',{env:{}}), /OAuth/);
  await assert.rejects(nextplay.search('AI',{env:{NEXTPLAY_ACCESS_TOKEN:'fixture'},fetch:async()=>new Response(null,{status:401})}),/HTTP 401/);
});

test('revised Wellfound slug updates ownership by source ID without queuing a second role', t => {
  const dir = sandbox(t);
  const run = input => JSON.parse(execFileSync(process.execPath,['linkedin-import.mjs','--json'], {
    cwd:root,encoding:'utf8',input,env:{PATH:process.env.PATH,HOME:dir,CAREER_OPS_ROOT:dir}
  }));
  const original = 'https://wellfound.com/jobs/31415-role';
  assert.equal(run('Remote Staff AI Engineer\nFixture Labs\nUS Remote\nAnnual base salary: $305k - $400k\n'+original).added,1);
  assert.equal(run('Equity: 0.25% – 0.5%\n'+original+'-updated').already,1);
  const path = join(dir,'data/pipeline.md');
  const index = readOpportunities(path);
  assert.equal(index.size,1);
  assert.equal(index.get(original).via,original+'-updated');
  const [row] = shortlist(readFileSync(path,'utf8'),profile,index);
  assert.equal(row.title,'Remote Staff AI Engineer');
  assert.equal(row.fit.opportunity.label,'Priority');
  assert.match(row.fit.opportunity.detail,/0.25%–0.5%/);
  assert.match(row.fit.opportunity.question,/vesting/);
});

test('a country or timezone restriction requests review, and RSUs remain different from options', () => {
  const pay = {min:310000,max:420000,period:'year',basis:'base',currency:'USD'};
  const fit = evidence => scorePosting({...base,evidence:{...evidence,pay}},targets).opportunity;
  assert.equal(fit({eligibleCountries:['Canada']}).label,'Clarify');
  assert.equal(fit({location:'US Remote, Eastern time zone'}).label,'Clarify');
  assert.match(fit({equity:parseEquity('Stock options')}).detail,/Stock options/);
  assert.match(fit({equity:parseEquity('RSUs')}).detail,/RSUs/);
  const ashby = ashbyEvidence({compensation:{compensationTiers:[{title:'US',components:[
    {compensationType:'EquityPercentage',summary:'0.12% – 0.25%'}
  ]}]}});
  assert.equal(ashby.equity.maxPct,0.25);
});

test('an unusable evidence file warns without blocking queue writes or duplicating retries', async t => {
  const dir = sandbox(t);
  const pipelinePath = join(dir, 'data/pipeline.md');
  const opts = { pipelinePath, scanHistoryPath: join(dir, 'data/history.tsv'), historyPolicy: {} };
  const badFile = evidencePath(pipelinePath);
  writeFileSync(badFile, 'broken json\n');
  const warnings = [];
  t.mock.method(console, 'warn', msg => warnings.push(msg));
  const job = { ...base, salary };
  assert.equal(await appendToPipeline([job], opts), 1);
  assert.equal(await appendToPipeline([], { ...opts, enrichOnly: [job] }), 0);
  assert.equal(readFileSync(pipelinePath, 'utf8').split(base.url).length, 2);
  assert.equal(readFileSync(badFile, 'utf8'), 'broken json\n');
  assert.equal(warnings.filter(msg => msg.includes('opportunity-evidence.jsonl')).length, 2);
  writeFileSync(badFile, '');
  await appendToPipeline([], { ...opts, enrichOnly: [job] });
  assert.equal(readOpportunities(pipelinePath).get(base.url).pay.min, salary.min);
});

test('Next Play accepts chunked SSE, ignores unrelated messages and stops at the matching result', async () => {
  const results = [null, { protocolVersion: '2025-06-18' },
    { tools: [{ name: 'search_jobs', inputSchema: { properties: { query: { type: 'string' } } } }] },
    { structuredContent: { jobs: [base] } }];
  const jobs = await nextplay.search('AI', { env: { NEXTPLAY_ACCESS_TOKEN: 'fixture' },
    fetch: async (_, { body }) => {
      const { id } = JSON.parse(body);
      if (!id) return new Response(null, { status: 202 });
      const stream = new ReadableStream({
        start(controller) {
          for (const line of [': ping\r\ndata: {"id":99,"result":{}}\r\n\r', '\ndata: {"id":', id + ',\r\n',
            'data: "result":' + JSON.stringify(results[id]) + '}\r\n\r\n']) {
            controller.enqueue(new TextEncoder().encode(line));
          }
          controller.close();
        },
      });
      return new Response(stream, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
    },
  });
  assert.equal(jobs[0].url, base.url);
});

test('sparse evidence preserves qualifiers only for compatible bands and honors explicit changes', async t => {
  const dir = sandbox(t);
  const pipelinePath = join(dir, 'data/pipeline.md');
  const opts = { pipelinePath, scanHistoryPath: join(dir, 'data/history.tsv'), historyPolicy: {} };
  const save = async fields => {
    await appendToPipeline([{ ...base, source: 'feed', ...fields }], opts);
    return readOpportunities(pipelinePath).get(base.url);
  };
  await save({ salary, payBasis: 'total', equity: { minPct: 0.1, maxPct: 0.5 } });
  const replay = await save({ salary: { ...salary, period: undefined }, equity: { status: 'offered' } });
  assert.equal(replay.equity.maxPct, 0.5);
  assert.equal(replay.pay.basis, 'total');
  assert.equal(replay.pay.period, 'year');
  const revised = await save({ salary: { ...salary, min: 180000 }, equity: { status: 'none' } });
  assert.deepEqual(revised.equity, { status: 'none' });
  assert.equal(revised.pay.basis, 'unknown');
  assert.equal(revised.payBasis, undefined);
});

test('plugin repeats with tracking variants enrich the queued URL', async t => {
  const pipelinePath = join(sandbox(t), 'data/pipeline.md');
  const opts = { pipelinePath, scanHistoryPath: pipelinePath + '.tsv', historyPolicy: {} };
  await appendToPipeline([base], opts);
  const result = admitPluginJobs([{ ...base, url: base.url + '?utm_source=alert', salary, payBasis: 'total' }], {
    id: 'fixture', jobPostings: true, pipelineUrls: new Set([base.url]),
    gateOptions: { seen: new Set([base.url]), blacklist: new Map() },
  });
  assert.equal(result.jobs.length, 0);
  await appendToPipeline([], { ...opts, enrichOnly: result.repeats });
  assert.equal(readOpportunities(pipelinePath).get(base.url)?.pay.basis, 'total');
});

test('board posting identities distinguish job paths without tracking or trailing slash differences', async () => {
  const { aggregatorPostingId } = await import('../url-key.mjs');
  for (const host of ['nextplay.so', 'speedrun-talent-network.com']) {
    const id = path => aggregatorPostingId('https://' + host + path);
    assert.ok(id('/jobs/eng-1'));
    assert.deepEqual(id('/jobs/eng-1/?ref=mail'), id('/jobs/eng-1'));
    assert.notDeepEqual(id('/jobs/eng-1'), id('/jobs/eng-2'));
    assert.equal(id('/jobs'), null);
  }
});

test('Getro preserves one-sided pay through pipeline storage without guessing a period', async t => {
  const { default: getro } = await import('../providers/getro.mjs');
  const rows = [
    { ...base, compensation_amount_max_cents: 20_000_000 },
    { ...base, url: 'https://example.org/2', title: 'ML Engineer', compensation_period: '', compensation_amount_min_cents: 18_000_000 },
    { ...base, url: 'https://example.org/3', title: 'AI Architect', compensation_period: 'year', compensation_amount_max_cents: 31_000_000 },
  ];
  const jobs = await getro.fetch({ name: 'Demo', careers_url: 'https://jobs.example.org', getro_collection: 1 }, {
    fetchJson: async () => ({ results: { count: rows.length, jobs: rows.map(row => ({ ...row, compensation_currency: 'USD' })) } }),
  });
  const pipelinePath = join(sandbox(t), 'data/pipeline.md');
  await appendToPipeline(jobs, { pipelinePath, scanHistoryPath: pipelinePath + '.tsv', historyPolicy: {} });
  const evidence = readOpportunities(pipelinePath);
  const unknown = { currency: 'USD', period: 'unknown', basis: 'unknown' };
  assert.deepEqual(evidence.get(rows[0].url).pay, { ...unknown, max: 200000 });
  assert.deepEqual(evidence.get(rows[1].url).pay, { ...unknown, min: 180000 });
  assert.deepEqual(evidence.get(rows[2].url).pay, { ...unknown, period: 'year', max: 310000 });
  assert.equal(jobs[0].salary.posted, undefined);
  assert.equal(jobs[1].salary.posted, undefined);
  assert.deepEqual(jobs[2].salary.posted, { max: 310000 });
});

test('Next Play annualizes structured rates and retains one-sided original amounts', async () => {
  const { nextPlayJob } = await import('../plugins/nextplay/index.mjs');
  for (const [period, min, expected] of [['hour', 100, 208000], ['month', 20000, 240000]]) {
    const job = nextPlayJob({ ...base, compensation: { period, min, currency: 'USD', basis: 'base' } });
    assert.equal(job.salary.min, expected);
    assert.equal(job.salary.period, period);
    assert.deepEqual(job.salary.posted, { min });
    assert.equal(job.salary.max, undefined);
  }
});

test('total currency validation trims codes consistently with the salary filter', async () => {
  const { validatePortalsConfig } = await import('../validate-portals.mjs');
  const invalid = async currency => (await validatePortalsConfig({
    salary_filter: { ...config.salary_filter, currency },
  })).errors.some(e => e.path === 'salary_filter.currency');
  assert.equal(await invalid(' usd '), false);
  assert.equal(await invalid('   '), true);
});

test('rescuing a title miss cannot bypass the annual total floor', t => {
  const dir = sandbox(t);
  const fixtures = [150000, 320000].map(pay => ({
    ...base, title: 'Technical Staff ' + pay, url: base.url + pay,
    description: 'Inference\nTotal compensation: $' + pay + ' per year',
  }));
  writeFileSync(join(dir, 'portals.yml'), JSON.stringify({
    ...config, title_filter: { positive: ['Engineer'] },
    content_filter: { rescue_title_misses: true, positive: ['Inference'] },
    tracked_companies: [{name: 'Fixture', careers_url: 'https://job-boards.greenhouse.io/fixture'}],
  }));
  const preload = join(dir, 'provider.mjs');
  writeFileSync(preload, [
    'import provider from ' + JSON.stringify(new URL('providers/greenhouse.mjs', root).href) + ';',
    'provider.fetchListing = undefined;',
    'provider.fetch = async () => ' + JSON.stringify(fixtures) + ';',
    'globalThis.fetch = async () => { throw new Error("Unexpected request"); };',
  ].join('\n'));
  execFileSync(process.execPath, ['--import', pathToFileURL(preload).href, 'scan.mjs'], {
    cwd: root, env: { PATH: process.env.PATH, HOME: dir, CAREER_OPS_ROOT: dir }, timeout: 20000,
  });
  const pipeline = readFileSync(join(dir, 'data/pipeline.md'), 'utf8');
  assert.ok(pipeline.includes(fixtures[1].url), pipeline);
  assert.ok(!pipeline.includes(fixtures[0].url), pipeline);
});

for (const url of ['https://wellfound.com/jobs/123-demo', 'https://www.linkedin.com/jobs/view/123456789']) {
  test('a title ending in a work mode stays a title on ' + new URL(url).hostname, () => {
    const [job] = emailJobCards('AI Engineer (Remote)\nAcme\nRemote, US\n' + url);
    assert.equal(job.title, 'AI Engineer (Remote)');
    assert.equal(job.company, 'Acme');
    assert.equal(job.location, 'Remote, US');
    assert.equal(emailJobCards('AI Engineer (Remote)\n' + url)[0].title, 'AI Engineer (Remote)');
  });
}

test('a labelled LinkedIn link keeps its explicit title below a standalone location', () => {
  const url = 'https://www.linkedin.com/jobs/view/123456789';
  for (const location of ['United States (Remote)', 'Dallas, TX']) {
    const text = location + '\nAI Engineer <' + url + '>';
    const jobs = alertOffers(planJobImport(text, '').added, text);
    assert.deepEqual(jobs.map(j => [j.url, j.title, j.location]), [[url, 'AI Engineer', location]]);
  }
});

test('MIME transfer encoding is discarded before collecting fields', async () => {
  const { decodeBase64Parts } = await import('../lib/linkedin-import.mjs');
  const body = 'AI Engineer\nAcme\nUS (Remote)\nhttps://wellfound.com/jobs/123-demo';
  const [job] = emailJobCards(decodeBase64Parts('Content-Transfer-Encoding: base64\n\n' + Buffer.from(body).toString('base64')));
  assert.equal(job.title, 'AI Engineer');
  assert.equal(job.company, 'Acme');
});

test('HTML cards preserve per-link pay without leaking across adjacent postings', () => {
  const html = '<p>AI Engineer</p><p>Acme</p><p>US (Remote)</p><p><b>Base salary:</b> $250,000 per year</p>' +
    '<a href="https://wellfound.com/jobs/123-demo">View job</a>' +
    '<div>ML Engineer</div><div>Other</div><div>Remote, US</div>' +
    '<a href="https://www.ycombinator.com/companies/other/jobs/abc123-role">Apply</a>' +
    '<p>Staff AI Engineer</p><p>Three</p><p>Total compensation: $310K per year</p>' +
    '<a href="https://www.linkedin.com/jobs/view/123456789">View job</a>';
  const jobs = alertOffers(planJobImport(html, '').added, html);
  assert.deepEqual(jobs.map(j => j.salary?.min), [310000, 250000, undefined]);
  assert.deepEqual(jobs.map(j => j.title), ['Staff AI Engineer', 'AI Engineer', 'ML Engineer']);
});

test('HTML cards use the anchor destination even when another attribute contains a link', () => {
  const [job] = emailJobCards('<p>AI Engineer</p><a title="old href=\'https://wellfound.com/jobs/777-old\'" href="https://wellfound.com/jobs/555-current">View job</a>');
  assert.equal(job?.url, 'https://wellfound.com/jobs/555-current');
});

test('conflicting base amounts leave later equity and an independent total intact', () => {
  const lines = ['Base salary: $210K per year', 'Base salary: $250K per year', 'No equity'];
  assert.deepEqual(payFromCard(lines), { equity: { status: 'none' } });
  const both = payFromCard([...lines, 'Total compensation: $310K per year']);
  assert.equal(both.salary.min, 310000);
  assert.equal(both.basePay, undefined);
});

test('inline markup alone cannot hide labeled compensation or equity', () => {
  for (const tag of ['em', 'i', 'mark', 'custom-pay']) {
    const job = enrichPostingTerms({ description: '<' + tag + '>Annual total compensation: $315K per year</' + tag + '>' });
    assert.equal(job.salary?.min, 315000, tag);
    assert.equal(job.payBasis, 'total');
  }
  assert.equal(enrichPostingTerms({ description: '<small>Equity: 0.25%</small>' }).equity?.minPct, 0.25);
});

test('HTML descriptions preserve labeled pay and equity on separate lines', () => {
  const job = enrichPostingTerms({ description: '<p>Base salary: $250,000 per year</p><p>Equity: 0.1%</p>' });
  assert.equal(job.salary?.min, 250000);
  assert.equal(job.equity?.minPct, 0.1);
});

for (const [title, location] of [['Artificial Intelligence Engineer', 'Remote, US'], ['AI Engineer', 'Remote, US; no travel required']]) {
  test(title + ' qualifies for US remote priority in ' + location, () => {
    const evidence = { pay: { ...salary, min: 310000, max: 400000, basis: 'base' } };
    const decision = location => scorePosting({ title, location, evidence }, targets).opportunity.label;
    assert.equal(decision(location), 'Priority');
    assert.equal(decision('Remote, US; travel required'), 'Secondary');
  });
}

test('HTML alerts preserve unquoted links and ignore markup outside the visible card', () => {
  const html = '<!-- https://www.linkedin.com/jobs/view/99999999 -->' +
    '<p>AI Engineer</p><p>Acme</p><a href=https://wellfound.com/jobs/123-demo>Apply</a>';
  assert.deepEqual(planJobImport(html, '').added.map(j => j.url), ['https://wellfound.com/jobs/123-demo']);
  assert.deepEqual(emailJobCards(html).map(j => j.title), ['AI Engineer']);
});

test('a CR-delimited Next Play stream reports the matching RPC error', async () => {
  await assert.rejects(nextplay.search('AI', {
    env: { NEXTPLAY_ACCESS_TOKEN: 'fixture' },
    fetch: async () => new Response('data: {"id":1,"error":{"code":-32602}}\r\r', {
      headers: { 'Content-Type': 'text/event-stream' },
    }),
  }), /failed at initialize/);
});

test('a URL used as an anchor label cannot claim another posting’s salary', () => {
  const target = 'https://wellfound.com/jobs/222-real';
  const html = '<p>AI Engineer</p><p>Example, AI</p><p>Remote, US</p><p>Base salary: $250K per year</p>' +
    '<a href="' + target + '"><b>https://wellfound.com/jobs/111-old</b></a>';
  assert.deepEqual(emailJobCards(html).map(j => [j.url, j.company, j.location, j.salary?.min]),
    [[target, 'Example, AI', 'Remote, US', 250000]]);
});

test('Next Play alert aliases join the original queued URL', () => {
  const queued = 'https://nextplay.so/job/abc';
  const alias = 'https://nextplay.so/jobs/abc/';
  const text = 'AI Engineer\nAcme\nBase salary: $250K per year\n' + alias + '\n' + queued;
  const plan = planJobImport(text, queued);
  assert.equal(plan.added.length, 0);
  assert.equal(plan.already.length, 1);
  const [job] = alertOffers(plan.already, text);
  assert.equal(job.url, queued);
  assert.equal(job.sourceUrl, alias);
  assert.equal(job.salary.min, 250000);
});

test('a partial repeat of a base band retains known terms alongside the total', async t => {
  const pipelinePath = join(sandbox(t), 'data/pipeline.md');
  const opts = { pipelinePath, scanHistoryPath: join(pipelinePath, '../history.tsv'), historyPolicy: {} };
  const job = { ...base, source: 'feed' };
  await appendToPipeline([{ ...job, salary: { ...salary, max: 330000 }, payBasis: 'total', basePay: salary }], opts);
  await appendToPipeline([{ ...job, salary: { min: salary.min, max: salary.max }, payBasis: 'base' }], opts);
  const row = readOpportunities(pipelinePath).get(base.url);
  assert.equal(row.pay.basis, 'total');
  assert.deepEqual(row.basePay, { ...salary, basis: 'base' });
});

test('Next Play keeps option values out of pay and preserves a separately quoted base', async () => {
  const { nextPlayJob } = await import('../plugins/nextplay/index.mjs');
  assert.equal(nextPlayJob({ ...base, equity: '$250K per year' }).salary, undefined);
  const job = nextPlayJob({ ...base, equity: '0.5%', salary: { ...salary, basis: 'base' },
    compensation: { ...salary, basis: 'total', max: 300000 } });
  assert.deepEqual(job.basePay, { ...salary, basis: 'base' });
  assert.equal(job.salary.max, 300000);
  assert.equal(job.equity.maxPct, 0.5);
});

test('identical salary quotes do not create a second compensation tier', () => {
  const quote = 'Base salary: $250K per year';
  assert.equal(payFromCard([quote, quote]).salary?.min, 250000);
  assert.equal(payFromCard([quote, 'Base salary: $210K per year', quote]).salary, undefined);
});

test('mixed markup preserves labelled posting links without treating custom tags as anchors', () => {
  const url = 'https://www.linkedin.com/jobs/view/123456789';
  for (const link of ['<' + url + '>', '&lt;' + url + '&gt;']) {
    const text = '<em>Dallas, TX</em>\nAI Engineer ' + link;
    const jobs = alertOffers(planJobImport(text, '').added, text);
    assert.deepEqual(jobs.map(j => [j.url, j.title, j.location]), [[url, 'AI Engineer', 'Dallas, TX']]);
  }
});

test('custom elements cannot introduce a phantom posting or split an inline pay label', () => {
  assert.deepEqual(emailJobCards('<a-job href="https://wellfound.com/jobs/111-false">View job</a-job>'), []);
  const target = 'https://wellfound.com/jobs/222-real';
  const html = '<a href="' + target + '"><https://wellfound.com/jobs/111-false></a>';
  assert.deepEqual(emailJobCards(html).map(j => j.url), [target]);
  const job = enrichPostingTerms({ description: '<p-label>Base salary:</p-label> $250K per year' });
  assert.equal(job.salary?.min, 250000);
});

test('a previous employer named Remote does not set the next recommendation’s location', () => {
  const text = [
    'AI Engineer<https://www.linkedin.com/jobs/view/123456789>',
    'Remote · Dallas, TX',
    'ML Engineer<https://www.linkedin.com/jobs/view/223456789>',
  ].join('\n');
  assert.deepEqual(emailJobCards(text).map(j => [j.title, j.location]),
    [['AI Engineer', 'Dallas, TX'], ['ML Engineer', '']]);
});

test('Getro ignores inverted pay ranges and nonnumeric bounds before applying salary filters', async () => {
  const { default: getro } = await import('../providers/getro.mjs');
  const rows = [
    { ...base, compensation_amount_min_cents: 30_000_000, compensation_amount_max_cents: 20_000_000 },
    { ...base, url: 'https://example.org/2', compensation_amount_min_cents: true, compensation_amount_max_cents: '25000000' },
  ];
  const jobs = await getro.fetch({ name: 'Demo', careers_url: 'https://jobs.example.org', getro_collection: 1 }, {
    fetchJson: async () => ({ results: { count: rows.length, jobs: rows } }),
  });
  assert.equal(jobs[0].salary, undefined);
  assert.deepEqual(jobs[1].salary, { max: 250000, currency: '' });
});
