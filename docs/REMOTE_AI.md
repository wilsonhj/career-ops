# Finding remote AI engineering jobs

Run these commands from the career-ops checkout. The shortlist reads pending jobs on disk. It does not call an LLM, apply for jobs, contact anyone or change the queue.

```sh
node rank-pipeline.mjs --opportunities --limit 10 --connections
npm run ui
```

In **Pipeline**, select **Best fit** to see pay, ownership and the reason for each priority. Expand **What to ask** for a suggested follow-up. **Newest** keeps chronological order. The same ranking function orders What's New before its display limit.

## Choose the pay thresholds

Merge these fields into the existing sections. This example targets US remote work. Use the same USD minimum in both files.

```yaml
# config/profile.yml
compensation:
  currency: USD
  minimum: "$200K total compensation"
  remote_ai_priority: true
  target_min: 300000
  # pay_tier: "US Zone A"
```

```yaml
# portals.yml
salary_filter:
  basis: total
  min: 200000
  currency: USD
location_filter:
  remote_title_fallback: false
```

Keep the rest of your location rules. With the title fallback off, a title containing “remote” cannot rescue a location that fails those rules. Add **AI Product Engineer**, **AI Deployment Engineer**, **ML Systems Engineer** and **Technical Staff + ML Platform** to `title_filter.positive` alongside your existing keywords.

For automatic scans and job plugins, the total-pay floor only rejects an explicit annual total with a comparable upper bound below the floor. A low base may still come with meaningful equity. Manual imports stay available for review. To turn off the new ordering, set `remote_ai_priority: false`. Remove `basis: total` to restore the original salary filter.

| Priority | Interpretation |
| --- | --- |
| Priority | A matching US remote engineering role with a stated annual USD base or total lower bound at or above the target. |
| Competitive | A matching US remote role meeting the floor but below the target on its lower bound. |
| Clarify | Confirm the work location, applicable pay tier or total package. An older salary cell alone cannot establish the pay basis. |
| Secondary | The title is outside scope, the listing requires an office or travel, the geography conflicts, or the stated annual total falls below the floor. |

Within a group, clearer remote eligibility comes first. Quantified ownership then outranks a general equity offer, undisclosed equity and explicit no equity, in that order. Comparable lower bounds break further ties. A legacy USD range can help order unresolved listings. Existing fit scores and dates still break ties. Salary, OTE, equity and bonus remain distinct. No option value is estimated. An Ashby listing with several pay tiers stays unresolved until you specify a single matching tier label in the profile. Leave that optional field unset when labels vary by employer.

## Bring in selected jobs

Use **Import job alerts** in the dashboard, or paste plain text into `node linkedin-import.mjs`. Supported direct links include LinkedIn jobs, Wellfound (formerly AngelList Talent), YC company jobs and Next Play job links. Put the following lines together for each posting. The example is fictional.

```text
Staff Applied AI Engineer
Example Labs
United States (Remote)
Base salary: $220K – $270K per year
Total compensation: $315K – $420K per year
Equity: 0.1% – 0.3%
https://wellfound.com/jobs/12345-example
```

A link alone can still be saved. A new Wellfound or YC alert with the same platform job ID can update the terms even if its title slug changes. Short plain-text cards above each link carry the best detail. HTML-only alerts, redirects, estimates and ambiguous ranges may need manual review. Re-importing an exact queued URL can add new terms. A similar title on a different platform is insufficient to transfer pay.

```sh
node linkedin-import.mjs --file alert.txt --dry-run
node linkedin-watch.mjs --dir data/linkedin-alerts --dry-run
node plugins.mjs run gmail --dry-run
```

Remove `--dry-run` to save jobs. The folder reader processes .eml, .txt and .mbox files and moves processed files aside. Use paste or the folder reader to extract salary and equity from cards offline. The bundled Gmail plugin imports job links and titles from a selected label using the existing Gmail OAuth configuration. It does not extract compensation.

For referrals, place your LinkedIn connections export in `data/Connections.csv`. The optional `--connections` flag returns matching counts and a people-search link. Missing export data yields a null count. The dashboard referral link opens LinkedIn only when clicked. To request public employer checks for up to ten jobs, run `node rank-pipeline.mjs --opportunities --confirm-employer`. It can contact employer ATS APIs and reports possible matches without rewriting the queue.

## Scan the VC and startup boards

Add or update these entries in the existing `job_boards` list. The [a16z feed](https://speedrun-talent-network.com/developers) uses its wider network here. The Insight Partners entry scans its portfolio board.

```yaml
job_boards:
  - name: a16z speedrun remote engineering
    provider: a16z-speedrun-talent
    careers_url: https://speedrun-talent-network.com/
    enabled: true
    max_pages: 3
    a16z_speedrun_talent:
      filters: { scope: everywhere, fn: engineering, wp: remote, posted: 7d, sort: new }
      fetchDetails: true
      detailLimit: 25
  - name: Insight Partners (portfolio)
    careers_url: https://jobs.insightpartners.com/jobs
    provider: getro
    getro_max_pages: 5
    getro_max_age_days: 7
    enabled: true
```

```sh
node validate-profile.mjs
node validate-portals.mjs
node scan.mjs --dry-run
npm run scan:yc -- --dry-run
```

The regular scan respects all enabled boards and companies. The YC command uses the existing YC seed list. A scan can miss jobs beyond its page cap or outside the time window.

## Optional Next Play account search

The plugin needs an authorized [Next Play MCP](https://nextplay.so/integrations/mcp) client that can supply a short-lived access token for `https://nextplay.so/mcp` with `nextplay:read`. It does not implement OAuth sign-in or renewal. Keep the token in the process environment as `NEXTPLAY_ACCESS_TOKEN`. Never place credentials in the profile, YAML, alert text or command arguments.

```yaml
# config/plugins.yml
plugins:
  nextplay:
    enabled: true
```

```sh
node plugins.mjs run nextplay search "AI engineer" --dry-run
```

The plugin discovers the server's `search_jobs` schema, requests one page, and processes up to 20 returned records. If the server requires additional filters, pass a quoted JSON object with the advertised field names as the query. The dry run still sends a search to Next Play. Remove `--dry-run` to admit eligible results to the local queue. A missing grant or unrecognized result format stops the search. Selected job links can also be pasted locally.

## Local data and checks

The pipeline stays in Markdown. `data/opportunity-evidence.jsonl` holds structured observations, including source links, timestamps, locations and compensation terms. Treat this file and the connections CSV as private. Back up the evidence alongside the queue. A custom pipeline filename uses an adjacent `.opportunities.jsonl` file. Removing evidence loses the structured terms and leaves the original queue readable.

Run `node --test tests/remote-ai-opportunities.test.mjs` to exercise the parser, scanner gates, persistence, ranking, CLI and simulated Next Play responses with temporary data.
