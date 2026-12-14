import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sourcePath = resolve(repositoryRoot, "docs/agent-guide.md");
const outputPath = resolve(repositoryRoot, "apps/mcp-server/src/agent-guide.generated.ts");

export function renderAgentGuideModule(markdown) {
  if (typeof markdown !== "string" || markdown.length === 0) {
    throw new Error("docs/agent-guide.md must be a non-empty string.");
  }
  return [
    "// Generated from docs/agent-guide.md by scripts/generate-agent-guide.mjs.",
    "// Do not edit by hand; run `pnpm --filter @ayrical-rf/mcp-server generate:agent-guide`.",
    "",
    `export const AGENT_GUIDE_MARKDOWN = ${JSON.stringify(markdown)};`,
    "",
  ].join("\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const markdown = readFileSync(sourcePath, "utf8");
  writeFileSync(outputPath, renderAgentGuideModule(markdown));
}
