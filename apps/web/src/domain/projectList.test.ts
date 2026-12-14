import type { ProjectSummary } from "@ayrical-rf/cloud-api";
import { describe, expect, it, vi } from "vitest";
import { ApiRequestError } from "../api/client";
import { me, projectSummary } from "../test/fixtures";
import { filterProjects, loadProjectList } from "./projectList";

function summary(id: string, orgId: string, name: string, updatedAt: string): ProjectSummary {
  return projectSummary({ id, orgId, name, updatedAt });
}

describe("unified project list", () => {
  it("merges every organization into one list, most recently updated first", async () => {
    const projects: Record<string, ProjectSummary[]> = {
      "org:mountain": [summary("p1", "org:mountain", "Foothills", "2026-08-02T00:00:00.000Z")],
      "org:plains": [
        summary("p2", "org:plains", "Eastern ring", "2026-08-09T00:00:00.000Z"),
        summary("p3", "org:plains", "Grain belt", "2026-07-01T00:00:00.000Z"),
      ],
    };

    const list = await loadProjectList(me(2), async (orgId) => projects[orgId] ?? []);

    expect(list.projects.map(({ project }) => project.id)).toEqual(["p2", "p1", "p3"]);
    expect(list.projects.map(({ organization }) => organization.name)).toEqual([
      "Plains Broadband",
      "Mountain Wireless",
      "Plains Broadband",
    ]);
    expect(list.unreadable).toEqual([]);
  });

  /**
   * A revoked membership on one organization must not blank a page that can
   * still show the other one's projects — and the failure has to stay visible,
   * because a silently short list looks exactly like an empty organization.
   */
  it("keeps the organizations that loaded and reports the one that did not", async () => {
    const list = await loadProjectList(me(2), async (orgId) => {
      if (orgId === "org:plains")
        throw new ApiRequestError(403, "forbidden", "You are not a member of this organization.");
      return [summary("p1", "org:mountain", "Foothills", "2026-08-02T00:00:00.000Z")];
    });

    expect(list.projects.map(({ project }) => project.id)).toEqual(["p1"]);
    expect(list.unreadable).toEqual([
      {
        organization: expect.objectContaining({ id: "org:plains" }),
        reason: "You are not a member of this organization.",
      },
    ]);
  });

  /** A 401 is different in kind: the session is gone, so the caller must re-auth. */
  it("propagates an expired session instead of showing a partial list", async () => {
    const listProjects = vi.fn(async () => {
      throw new ApiRequestError(401, "unauthorized", "Authentication is required");
    });

    await expect(loadProjectList(me(2), listProjects)).rejects.toBeInstanceOf(ApiRequestError);
  });

  it("filters on project and organization name, case-insensitively", async () => {
    const list = await loadProjectList(me(2), async (orgId) =>
      orgId === "org:plains"
        ? [summary("p2", "org:plains", "Eastern ring", "2026-08-09T00:00:00.000Z")]
        : [summary("p1", "org:mountain", "Foothills", "2026-08-02T00:00:00.000Z")],
    );

    expect(filterProjects(list.projects, "FOOT").map(({ project }) => project.id)).toEqual(["p1"]);
    expect(filterProjects(list.projects, "plains").map(({ project }) => project.id)).toEqual([
      "p2",
    ]);
    expect(filterProjects(list.projects, "  ")).toHaveLength(2);
  });
});
