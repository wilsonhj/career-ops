import path from "node:path";
import { pathToFileURL } from "node:url";
import { careerOpsRoot } from "@/lib/career-ops";
import { resolveCodeRoot } from "./code-root.mjs";

// Server only. Use the same key and version reader as the command line.
export async function loadOpportunityReader() {
  const file = pathToFileURL(path.join(resolveCodeRoot(process.cwd()), "lib", "opportunity-evidence.mjs")).href;
  const { readOpportunities, evidenceKey } = await import(/* webpackIgnore: true */ file);
  const index = readOpportunities(path.join(careerOpsRoot(), "data", "pipeline.md"));
  return (url) => index.get(evidenceKey(url));
}
