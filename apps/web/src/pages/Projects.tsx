import { Bot, FolderPlus, Plus, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { fetchOrganizationProjects, isUnauthorized } from "../api/client";
import { roleLabel } from "../components/AppShell";
import { CopyField } from "../components/CopyField";
import { CreateProject } from "../components/CreateProject";
import { hostedMcpUrl } from "../domain/agentConnection";
import {
  filterProjects,
  type ListedProject,
  loadProjectList,
  type OrganizationRef,
  type ProjectList,
} from "../domain/projectList";
import { formatCount, formatDate } from "../format";
import { useSession, useSignedInSession } from "../session";
import { ModalDialog } from "../studio/components/ModalDialog";

const ALL = "";

function ProjectTable({ projects }: { readonly projects: readonly ListedProject[] }) {
  return (
    <table className="project-table">
      <thead>
        <tr>
          <th scope="col">Project</th>
          <th scope="col" className="num">
            Scenarios
          </th>
          <th scope="col" className="num">
            Revision
          </th>
          <th scope="col" className="num">
            Updated
          </th>
        </tr>
      </thead>
      <tbody>
        {projects.map(({ project }) => (
          <tr key={project.id}>
            <td>
              {/* Project ids are opaque and routinely contain `:`; encoding the segment keeps
                  a future id with a `/` or `#` in it from silently breaking the route. */}
              <Link
                className="project-table__link"
                to={`/app/projects/${encodeURIComponent(project.id)}`}
              >
                {project.name}
              </Link>
              <span className="project-table__state">{project.lifecycleState}</span>
              {project.description !== undefined && (
                <span className="sr-only">{project.description}</span>
              )}
            </td>
            <td className="num" data-label="Scenarios">
              {project.scenarios.length}
            </td>
            <td className="num mono" data-label="Revision">
              r{project.currentRevision}
            </td>
            <td className="num" data-label="Updated">
              {formatDate(project.updatedAt)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function OrganizationGroup({
  organization,
  projects,
  showHeading,
  query,
}: {
  readonly organization: OrganizationRef;
  readonly projects: readonly ListedProject[];
  readonly showHeading: boolean;
  readonly query: string;
}) {
  return (
    <section className="org-group" aria-label={organization.name}>
      {showHeading ? (
        <header className="org-group__heading">
          <h2>{organization.name}</h2>
          <span>{roleLabel(organization.role)}</span>
          <span>{formatCount(projects.length, "project")}</span>
        </header>
      ) : null}
      {projects.length > 0 ? (
        <ProjectTable projects={projects} />
      ) : (
        <p className="org-group__empty">
          {query ? `No project matches “${query}”.` : "No projects in this organization yet."}
        </p>
      )}
    </section>
  );
}

function AgentCallout({ origin }: { readonly origin: string }) {
  return (
    <aside className="agent-callout" aria-labelledby="agent-callout-title">
      <h2 id="agent-callout-title">
        <Bot size={16} aria-hidden="true" />
        Work with an AI agent
      </h2>
      <p>
        Claude, Cursor or Codex can open these projects, import survey data and plan links for you.
        One address covers every project you can see.
      </p>
      <CopyField value={hostedMcpUrl(origin)} label="hosted MCP URL" />
      <Link className="agent-callout__link" to="/app/connect">
        Set up an agent
      </Link>
    </aside>
  );
}

export default function Projects() {
  const me = useSignedInSession();
  const { forgetSession } = useSession();
  const [list, setList] = useState<ProjectList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [orgFilter, setOrgFilter] = useState(ALL);
  const [creating, setCreating] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey explicitly reloads server data after a creation attempt.
  useEffect(() => {
    let cancelled = false;
    setError(null);
    loadProjectList(me, (orgId) => fetchOrganizationProjects(orgId, undefined, me.user.id))
      .then((result) => {
        if (!cancelled) setList(result);
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        // A 401 here means the cookie expired between `/me` and this call; drop
        // the session so the route gate sends the visitor back to sign in.
        if (isUnauthorized(cause)) forgetSession();
        else setError("The project list could not be loaded. Reload to try again.");
      });
    return () => {
      cancelled = true;
    };
  }, [me, forgetSession, refreshKey]);

  const visible = list === null ? [] : filterProjects(list.projects, query);
  const unreadable = new Set(list?.unreadable.map(({ organization }) => organization.id));
  const groups = me.organizations
    .filter((organization) => orgFilter === ALL || organization.id === orgFilter)
    .filter((organization) => !unreadable.has(organization.id))
    .map((organization) => ({
      organization,
      projects: visible.filter((entry) => entry.organization.id === organization.id),
    }));
  const multipleOrganizations = me.organizations.length > 1;
  const hasProjects = list !== null && list.projects.length > 0;
  const origin = window.location.origin;

  return (
    <main className="page-body projects-page">
      <div className="page-heading">
        <div>
          <h1>Projects</h1>
          <p className="page-heading__sub">
            {me.organizations.length === 0
              ? "Your account is not in an organization yet."
              : multipleOrganizations
                ? `${list ? `${formatCount(list.projects.length, "project")} across ` : ""}${me.organizations.length} organizations`
                : me.organizations[0]?.name}
          </p>
        </div>
        <button type="button" className="btn btn--primary" onClick={() => setCreating(true)}>
          <Plus size={16} aria-hidden="true" />
          New project
        </button>
      </div>

      <div className="projects-layout">
        <div className="projects-layout__main">
          {hasProjects ? (
            <div className="list-toolbar">
              <label className="search-field">
                <Search size={15} aria-hidden="true" />
                <span className="sr-only">Filter projects</span>
                <input
                  type="search"
                  placeholder="Filter projects"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
              {multipleOrganizations ? (
                <label className="org-select">
                  <span className="sr-only">Organization</span>
                  <select
                    className="field__control"
                    value={orgFilter}
                    onChange={(event) => setOrgFilter(event.target.value)}
                  >
                    <option value={ALL}>All organizations</option>
                    {me.organizations.map((organization) => (
                      <option key={organization.id} value={organization.id}>
                        {organization.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
            </div>
          ) : null}

          {error !== null && (
            <p className="notice notice--error" role="alert">
              {error}
            </p>
          )}
          {list?.unreadable.map(({ organization, reason }) => (
            <p className="notice" key={organization.id}>
              Projects for <strong>{organization.name}</strong> could not be listed. {reason}
            </p>
          ))}

          {list === null && error === null && <p className="loading">Loading projects…</p>}

          {list !== null && !hasProjects && (
            <div className="empty-panel">
              <FolderPlus size={22} aria-hidden="true" />
              <h2>No projects yet</h2>
              <p>
                Create a project, import a portable project, or push one with the CLI. An agent
                connected to Studio can also start one from your LINKPlanner, KMZ or CSV files.
              </p>
              <div className="empty-panel__actions">
                <button
                  type="button"
                  className="btn btn--primary"
                  onClick={() => setCreating(true)}
                >
                  <Plus size={16} aria-hidden="true" />
                  New project
                </button>
                <Link className="btn btn--secondary" to="/app/connect">
                  <Bot size={16} aria-hidden="true" />
                  Connect an agent
                </Link>
              </div>
            </div>
          )}

          {hasProjects &&
            groups.map(({ organization, projects }) => (
              <OrganizationGroup
                key={organization.id}
                organization={organization}
                projects={projects}
                showHeading={multipleOrganizations}
                query={query}
              />
            ))}
        </div>
        <AgentCallout origin={origin} />
      </div>

      <ModalDialog
        open={creating}
        title="New project"
        description="Start an empty project or import a portable .rfstudio.json file."
        className="new-project-dialog"
        onDismiss={() => setCreating(false)}
      >
        <CreateProject
          me={me}
          onCreated={() => setRefreshKey((key) => key + 1)}
          onCancel={() => setCreating(false)}
        />
      </ModalDialog>
    </main>
  );
}
