# LinkedIn job alerts

LinkedIn sends job alerts to your inbox. CareerOps can add those jobs to `data/pipeline.md`. You save the email as a file. CareerOps does not open LinkedIn.

The 15-minute worker from option B in [docs/AUTOMATION.md](AUTOMATION.md) reads the folder. A plain `scan.mjs` schedule does not. Running one saved job by hand does not either.

Each job is stored as `https://www.linkedin.com/jobs/view/{id}`. A job already in the pipeline or the tracker is skipped.

## Save the email in a folder

This path has no password and no API key.

1. Create `data/linkedin-alerts` in your CareerOps data root.
2. In your mail app, write each message to a temporary name that does not end in `.eml`, `.txt`, or `.mbox`, such as `alert.eml.part`. When the write finishes, rename it to one of those three endings. The importer reads only those endings, so a file already named `draft.eml` can be imported before the write finishes.
3. Run `node linkedin-watch.mjs` once to confirm a job lands in the pipeline. `--dir` points at another folder. `--json` prints the result as JSON. `--dry-run` prints the count and writes nothing.
4. Install the 15-minute worker if you have not already. macOS and Linux use `sh web/scripts/install-scan-schedule.sh`. Windows uses `powershell.exe -NoProfile -ExecutionPolicy Bypass -File web/scripts/install-scan-schedule.ps1`. The steps are in [docs/AUTOMATION.md](AUTOMATION.md).

An imported file moves to `data/linkedin-alerts/imported/`. A file over 2,000,000 characters stays where it is, and so does a file that cannot be read. The command names that file.

## From an AI agent with a mail connector

If your AI CLI has a mail connector (for example a Gmail connector) you do not need a mail app export. Ask it to search your mail for LinkedIn job-alert messages since the last run, and to write each message's text into `data/linkedin-alerts/` as described above: a temporary name first, then renamed to end in `.txt`. Then run `node linkedin-watch.mjs`. The agent only reads your mail; it does not open LinkedIn. Alerts reach this path only if LinkedIn sends them to the mailbox that connector reads, so check which address your LinkedIn account uses.

## What this does not do

CareerOps does not log into LinkedIn, does not open LinkedIn search, and does not send messages.
