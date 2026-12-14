import { KeyRound } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useState } from "react";
import { roleLabel } from "../components/AppShell";
import { CopyField } from "../components/CopyField";
import {
  type AgentAccess,
  agentAccess,
  CLI_BUILD_STEPS,
  hostedMcpUrl,
} from "../domain/agentConnection";
import type { OrganizationRef } from "../domain/projectList";
import { useSignedInSession } from "../session";

interface Step {
  readonly text: ReactNode;
  readonly code?: { readonly value: string; readonly label: string };
}

interface Client {
  readonly id: string;
  readonly name: string;
  readonly steps: readonly Step[];
  readonly note?: ReactNode;
}

function clients(origin: string): readonly Client[] {
  const url = hostedMcpUrl(origin);
  return [
    {
      id: "claude",
      name: "Claude",
      steps: [
        {
          text: (
            <>
              In Claude (claude.ai, Claude Desktop or Claude mobile), open{" "}
              <strong>Customize &gt; Connectors</strong> and add a custom connector with this URL.
            </>
          ),
          code: { value: url, label: "connector URL" },
        },
        {
          text: (
            <>
              Click <strong>Add</strong>, then <strong>Connect</strong> to sign in.
            </>
          ),
        },
      ],
      note: (
        <>
          On Team and Enterprise plans an owner adds it once in{" "}
          <strong>Organization settings &gt; Connectors</strong>. Connectors added here also appear
          in Claude Code when it is signed in with the same claude.ai account.
        </>
      ),
    },
    {
      id: "claude-code",
      name: "Claude Code",
      steps: [
        {
          text: "Add the server:",
          code: {
            value: `claude mcp add --scope user --transport http rf-studio ${url}`,
            label: "Claude Code command",
          },
        },
        {
          text: (
            <>
              Run <code>/mcp</code> in Claude Code, select <code>rf-studio</code>, and sign in.
            </>
          ),
        },
      ],
    },
    {
      id: "cursor",
      name: "Cursor",
      steps: [
        {
          text: (
            <>
              Add this to <code>~/.cursor/mcp.json</code> (all projects) or{" "}
              <code>.cursor/mcp.json</code> (one workspace).
            </>
          ),
          code: {
            value: JSON.stringify({ mcpServers: { "rf-studio": { url } } }, null, 2),
            label: "Cursor configuration",
          },
        },
        { text: "Sign in when Cursor's MCP settings show the server needs login." },
      ],
    },
    {
      id: "codex",
      name: "Codex",
      steps: [
        {
          text: "Add the server:",
          code: { value: `codex mcp add rf-studio --url ${url}`, label: "Codex command" },
        },
        {
          text: "Sign in:",
          code: { value: "codex mcp login rf-studio", label: "Codex sign-in command" },
        },
      ],
    },
    {
      id: "local",
      name: "Local CLI",
      steps: [
        {
          text: (
            <>
              Clone the <a href="https://github.com/Ayrical/ayrical-rf-studio">source repository</a>
              . Install the prerequisites in the README and run these commands from the repository
              root.
            </>
          ),
          code: {
            value: CLI_BUILD_STEPS.map(([, command]) => command).join("\n"),
            label: "CLI build commands",
          },
        },
        {
          text: "To access shared projects, sign in to this server. Open the verification URL and approve the code.",
          code: {
            value: `node apps/cli/dist/cli.js login --server ${origin} --set-default\nnode apps/cli/dist/cli.js whoami\nnode apps/cli/dist/cli.js cloud projects`,
            label: "sign-in commands",
          },
        },
        {
          text: "For a local file, skip sign-in. Replace both paths below to give Claude Code read-only access to one project.",
          code: {
            value:
              "claude mcp add --scope user rf-studio-local -- node /absolute/path/to/apps/cli/dist/cli.js mcp --project /absolute/path/to/project.rfstudio --actor-id claude-operator --read-only",
            label: "local MCP registration command",
          },
        },
      ],
      note: (
        <>
          If you installed the CLI on your PATH, use <code>rf-studio</code> in place of{" "}
          <code>node apps/cli/dist/cli.js</code>.
        </>
      ),
    },
  ];
}

const CAPABILITIES = [
  "List your projects and start new ones",
  "Import LINKPlanner, KML/KMZ, CSV and GeoJSON files",
  "Add sites, devices and RF links",
  "Run link budgets and terrain calculations",
  "Compare scenarios and export the project",
] as const;

function accessCopy(access: AgentAccess): { status: string; detail: string } {
  switch (access.kind) {
    case "read":
      return { status: "Read only", detail: "Editing needs the editor role or higher." };
    case "read-write":
      return { status: "Read and edit", detail: "Your agent can read and edit projects." };
  }
}

function OrganizationAccess({ organization }: { readonly organization: OrganizationRef }) {
  const access = agentAccess(organization);
  const { status, detail } = accessCopy(access);
  return (
    <li className="org-access" data-access={access.kind}>
      <span className="org-access__lamp" aria-hidden="true" />
      <div className="org-access__body">
        <span className="org-access__name">{organization.name}</span>
        <span className="org-access__status">{status}</span>
        <span className="org-access__detail">{detail}</span>
        <span className="org-access__meta">
          <span>{roleLabel(organization.role)} role</span>
        </span>
      </div>
    </li>
  );
}

function ClientTabs({ origin }: { readonly origin: string }) {
  const list = clients(origin);
  const [selected, setSelected] = useState(list[0]?.id ?? "");
  const client = list.find(({ id }) => id === selected) ?? list[0];
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const index = list.findIndex(({ id }) => id === selected);
    const next =
      event.key === "ArrowRight"
        ? (index + 1) % list.length
        : event.key === "ArrowLeft"
          ? (index - 1 + list.length) % list.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? list.length - 1
              : -1;
    const target = list[next];
    if (!target) return;
    event.preventDefault();
    setSelected(target.id);
    document.getElementById(`client-tab-${target.id}`)?.focus();
  };
  if (!client) return null;
  return (
    <>
      <div className="segmented" role="tablist" aria-label="Assistant">
        {list.map(({ id, name }) => (
          <button
            key={id}
            id={`client-tab-${id}`}
            type="button"
            role="tab"
            aria-selected={id === selected}
            aria-controls="client-panel"
            tabIndex={id === selected ? 0 : -1}
            onClick={() => setSelected(id)}
            onKeyDown={onKeyDown}
          >
            {name}
          </button>
        ))}
      </div>
      <div
        className="client-panel"
        id="client-panel"
        role="tabpanel"
        aria-labelledby={`client-tab-${client.id}`}
      >
        {/* Keyed by client so copy confirmations never carry over to another tab's steps. */}
        <ol className="steps" key={client.id}>
          {client.steps.map((step, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: steps are static and ordered.
            <li key={index}>
              <p>{step.text}</p>
              {step.code ? (
                <CopyField
                  value={step.code.value}
                  label={step.code.label}
                  multiline={step.code.value.includes("\n")}
                />
              ) : null}
            </li>
          ))}
        </ol>
        {client.note ? <p className="client-panel__note">{client.note}</p> : null}
      </div>
    </>
  );
}

export default function ConnectAgent() {
  const me = useSignedInSession();
  const origin = window.location.origin;

  return (
    <main className="page-body connect-page">
      <div className="page-heading">
        <div>
          <h1>Connect an agent</h1>
          <p className="page-heading__sub">
            Let Claude, Cursor or Codex work on your Studio projects. You review what it changed and
            make small edits here.
          </p>
        </div>
      </div>

      <div className="connect-layout">
        <div className="connect-layout__main">
          <section className="endpoint" aria-labelledby="endpoint-title">
            <h2 id="endpoint-title">Hosted MCP server</h2>
            <p>One address covers every project in every organization you belong to.</p>
            <CopyField value={hostedMcpUrl(origin)} label="hosted MCP URL" />
            <p className="endpoint__note">
              <KeyRound size={16} aria-hidden="true" />
              The first time it connects, your agent opens a browser window to sign in with your
              Studio account. There is no token to paste.
            </p>
          </section>

          <section className="setup" aria-labelledby="setup-title">
            <h2 id="setup-title">Set up your assistant</h2>
            <ClientTabs origin={origin} />
          </section>
        </div>

        <aside className="connect-layout__side">
          <section aria-labelledby="access-title">
            <h2 id="access-title">Access by organization</h2>
            {me.organizations.length > 0 ? (
              <ul className="org-access-list">
                {me.organizations.map((organization) => (
                  <OrganizationAccess key={organization.id} organization={organization} />
                ))}
              </ul>
            ) : (
              <p className="side-note">Your account is not in an organization yet.</p>
            )}
          </section>
          <section aria-labelledby="abilities-title">
            <h2 id="abilities-title">What your agent can do</h2>
            <ul className="abilities">
              {CAPABILITIES.map((capability) => (
                <li key={capability}>{capability}</li>
              ))}
            </ul>
            <p className="side-note">
              Every change it makes is recorded in the project's History and can be undone. To keep
              a connection on one project, copy that project's address from the Agent menu in the
              planner.
            </p>
          </section>
        </aside>
      </div>
    </main>
  );
}
