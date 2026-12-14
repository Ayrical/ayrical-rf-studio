import type { MeResponse, ProjectSummary } from "@ayrical-rf/cloud-api";
import { ApiRequestError, isUnauthorized } from "../api/client";

export type OrganizationRef = MeResponse["organizations"][number];

export interface ListedProject {
  readonly project: ProjectSummary;
  readonly organization: OrganizationRef;
}

export interface UnreadableOrganization {
  readonly organization: OrganizationRef;
  readonly reason: string;
}

export interface ProjectList {
  readonly projects: readonly ListedProject[];
  /** Organizations whose list could not be read. Shown, never silently dropped. */
  readonly unreadable: readonly UnreadableOrganization[];
}

/**
 * One list across every organization the signed-in person belongs to.
 *
 * Two deliberate behaviours, both load-bearing:
 *  - A single organization failing (revoked membership, deleted org) must not
 *    blank the whole page; it is reported alongside the projects that did load.
 *  - A 401 is the exception: the session itself is gone, so it propagates and
 *    the route sends the visitor to sign in.
 */
export async function loadProjectList(
  me: MeResponse,
  listProjects: (orgId: string) => Promise<ProjectSummary[]>,
): Promise<ProjectList> {
  const projects: ListedProject[] = [];
  const unreadable: UnreadableOrganization[] = [];
  const results = await Promise.all(
    me.organizations.map(async (organization) => {
      try {
        return { organization, projects: await listProjects(organization.id) } as const;
      } catch (error) {
        if (isUnauthorized(error)) throw error;
        return { organization, error } as const;
      }
    }),
  );
  for (const result of results) {
    if ("error" in result) {
      unreadable.push({
        organization: result.organization,
        reason:
          result.error instanceof ApiRequestError
            ? result.error.message
            : "The project list could not be loaded.",
      });
      continue;
    }
    for (const project of result.projects)
      projects.push({ project, organization: result.organization });
  }
  return { projects: sortByRecency(projects), unreadable };
}

/** Most recently updated first; ties broken by name so the order is stable. */
export function sortByRecency(projects: readonly ListedProject[]): ListedProject[] {
  return [...projects].sort((left, right) => {
    const delta = Date.parse(right.project.updatedAt) - Date.parse(left.project.updatedAt);
    return delta !== 0 ? delta : left.project.name.localeCompare(right.project.name, "en-US");
  });
}

/** Case-insensitive match over the project name and its organization. */
export function filterProjects(
  projects: readonly ListedProject[],
  query: string,
): readonly ListedProject[] {
  const needle = query.trim().toLocaleLowerCase("en-US");
  if (needle === "") return projects;
  return projects.filter(
    ({ project, organization }) =>
      project.name.toLocaleLowerCase("en-US").includes(needle) ||
      organization.name.toLocaleLowerCase("en-US").includes(needle),
  );
}
