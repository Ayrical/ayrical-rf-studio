import { describe, expect, it } from "vitest";
import { me } from "../test/fixtures";
import { agentAccess, canEditProjects, hostedMcpUrl, projectMcpUrl } from "./agentConnection";

type Organization = ReturnType<typeof me>["organizations"][number];

function organization(role: Organization["role"]): Organization {
  return { ...(me().organizations[0] as Organization), role };
}

describe("hosted MCP addresses", () => {
  /** The bundle serves dev, staging and production; a baked-in host would send agents elsewhere. */
  it("derives both addresses from the serving origin", () => {
    expect(hostedMcpUrl("https://staging.example.test")).toBe("https://staging.example.test/mcp");
    expect(projectMcpUrl("https://staging.example.test", "abc-123")).toBe(
      "https://staging.example.test/mcp/abc-123",
    );
  });

  it("encodes the project id so an opaque id cannot change the path", () => {
    expect(projectMcpUrl("https://studio.test", "project:a/b#c")).toBe(
      "https://studio.test/mcp/project%3Aa%2Fb%23c",
    );
  });
});

describe("agent access per organization", () => {
  it.each(["owner", "admin", "editor"] as const)("reads and writes for an %s", (role) => {
    const org = organization(role);
    expect(canEditProjects(org)).toBe(true);
    expect(agentAccess(org)).toEqual({ kind: "read-write" });
  });

  it.each([
    "reviewer",
    "viewer",
  ] as const)("is read only for a %s, because writes would be refused", (role) => {
    const org = organization(role);
    expect(canEditProjects(org)).toBe(false);
    expect(agentAccess(org)).toEqual({ kind: "read" });
  });
});
