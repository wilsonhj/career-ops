# Talent networks

Toptal, A.Team, Braintrust, Arc.dev, Turing and similar networks vet candidates before showing them work. Their listings sit behind an account, so CareerOps does not scan them: a login in the way is a stop for a provider (see the Source Indexing Policy in [CONTRIBUTING.md](../CONTRIBUTING.md#source-indexing-policy), rule 6).

They still belong in a job search. You apply once, pass their vetting, keep your profile current and follow up. `talent-networks.mjs` keeps track of that.

## Set up

1. Copy `templates/talent-networks.example.yml` to `data/talent-networks.yml` in your data root.
2. For each network, set `status` (`not_started`, `applied`, `screening`, `vetted`, `active`, `paused`, `declined` or `rejected`), and optionally `applied_on`, `follow_up_on` (dates written `YYYY-MM-DD`), `next_step` and `notes`.
3. Run `node talent-networks.mjs`.

## Commands

- `node talent-networks.mjs`: every track, those with a follow-up due first.
- `node talent-networks.mjs --due`: only the tracks with a follow-up on or before today.
- `node talent-networks.mjs --today 2027-01-05`: as if it were that day.
- `node talent-networks.mjs --json`: the same, as JSON.

A file with a mistake (an unknown status, a date that is not `YYYY-MM-DD`, a missing or repeated name) is an error that names every problem, rather than a list that looks empty.

## What this does not do

It does not sign in, apply, or contact any network, and it reads none of their sites. Signing up and applying are yours to do on each network's own site.
