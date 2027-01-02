import path from "node:path";
import { pathToFileURL } from "node:url";
import { resolveCodeRoot } from "./code-root.mjs";

// Server only. Use the same key and version reader as the command line.
export async function loadOpportunityReader(dataRoot) {
  const file = pathToFileURL(path.join(resolveCodeRoot(process.cwd()), "lib", "opportunity-evidence.mjs")).href;
  const { readOpportunities, evidenceKey } = await import(/* webpackIgnore: true */ file);
  const index = readOpportunities(path.join(dataRoot, "data", "pipeline.md"));
  return (url) => index.get(evidenceKey(url));
}
