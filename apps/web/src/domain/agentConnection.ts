import type { OrganizationRef } from "./projectList";

/** The account-wide hosted MCP server: one connection for every project the account can see. */
export function hostedMcpUrl(origin: string): string {
  return `${origin}/mcp`;
}

/** A connection pinned to one cloud project. */
export function projectMcpUrl(origin: string, projectId: string): string {
  return `${origin}/mcp/${encodeURIComponent(projectId)}`;
}

export const CLI_BUILD_STEPS = [
  ["Dependencies", "pnpm install --frozen-lockfile"],
  ["Build", "pnpm cli:build"],
  ["Check the CLI", "node apps/cli/dist/cli.js --help"],
] as const;

/** Writes through any client (browser, CLI, hosted MCP) need the editor role or higher. */
export function canEditProjects(organization: OrganizationRef): boolean {
  return ["owner", "admin", "editor"].includes(organization.role);
}

export type AgentAccess = { readonly kind: "read" } | { readonly kind: "read-write" };

/**
 * What an agent connected to the hosted MCP server may do in one organization. Every member can
 * read; writes need everything a browser edit needs. The server enforces this; the page only
 * explains it.
 */
export function agentAccess(organization: OrganizationRef): AgentAccess {
  return canEditProjects(organization) ? { kind: "read-write" } : { kind: "read" };
}
