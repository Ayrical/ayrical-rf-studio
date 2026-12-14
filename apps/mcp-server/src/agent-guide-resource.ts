import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { AGENT_GUIDE_MARKDOWN } from "./agent-guide.generated.js";

/**
 * Stable URI for the agent guide resource. MCP-only agents reach the same
 * task-recipe playbook a CLI user reads at docs/agent-guide.md by listing
 * resources and reading this URI — no filesystem access required.
 */
export const AGENT_GUIDE_RESOURCE_URI = "rfstudio://guide/agent";

/**
 * Registers the read-only agent guide as an MCP resource. The content is
 * generated verbatim from docs/agent-guide.md (see agent-guide.generated.ts),
 * so it cannot drift from the CLI-facing playbook. This carries no session
 * state and is available on every connection, including read-only ones.
 */
export function registerAgentGuideResource(server: McpServer): void {
  server.registerResource(
    "agent-guide",
    AGENT_GUIDE_RESOURCE_URI,
    {
      title: "Ayrical RF Studio agent guide",
      description:
        "Task recipes and CLI equivalents for driving Ayrical RF Studio over MCP — the content of docs/agent-guide.md. Read-only reference; safe to fetch at any time.",
      mimeType: "text/markdown",
    },
    (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/markdown",
          text: AGENT_GUIDE_MARKDOWN,
        },
      ],
    }),
  );
}
