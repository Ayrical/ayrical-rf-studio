import { Bot } from "lucide-react";
import type { MouseEvent } from "react";
import { Link } from "react-router";
import { CopyField } from "../../components/CopyField";
import { usePopover } from "../../components/usePopover";
import { hostedMcpUrl, projectMcpUrl } from "../../domain/agentConnection";

/** The planner's entry point to hosted MCP: both addresses, and the full setup page. */
export function AgentMenu({
  projectId,
  onLeave,
}: {
  readonly projectId: string;
  /** Guard for leaving the planner (a pending change must be resolved first). */
  readonly onLeave: (event: MouseEvent) => void;
}) {
  const popover = usePopover();
  const origin = window.location.origin;
  return (
    <div className="popover-anchor">
      <button type="button" className="tool tool--agent" {...popover.triggerProps}>
        <Bot size={16} aria-hidden="true" />
        <span className="tool__label">Agent</span>
      </button>
      {popover.open ? (
        <div
          className="popover agent-popover"
          role="dialog"
          aria-label="Connect an agent"
          {...popover.panelProps}
        >
          <p className="agent-popover__lead">
            Paste an address into Claude, Cursor or Codex. The agent signs in with your Studio
            account in a browser window.
          </p>
          <div className="agent-popover__row">
            <span>All your projects</span>
            <CopyField value={hostedMcpUrl(origin)} label="hosted MCP URL" />
          </div>
          <div className="agent-popover__row">
            <span>Only this project</span>
            <CopyField value={projectMcpUrl(origin, projectId)} label="project MCP URL" />
          </div>
          <Link className="agent-popover__link" to="/app/connect" onClick={onLeave}>
            Setup steps for each assistant
          </Link>
        </div>
      ) : null}
    </div>
  );
}
