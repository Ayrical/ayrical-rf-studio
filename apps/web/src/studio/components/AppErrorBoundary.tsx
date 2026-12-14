import { Component, type ReactNode } from "react";
import { lookupPendingCloudDraft } from "../domain/cloudProjectSession";
import { captureAutomaticException, redactDiagnosticText } from "../domain/diagnostics";
import { PendingDraftDownload } from "./PendingDraftDownload";

interface State {
  error: Error | undefined;
}

/** A render failure never replaces or edits the cloud ledger or pending operation. */
export class AppErrorBoundary extends Component<
  {
    children: ReactNode;
    userId: string;
    cloudProjectId: string;
    onRetry: () => void;
    /** What survived the failure; defaults to the cloud wording. */
    retainedNotice?: string;
  },
  State
> {
  override state: State = { error: undefined };
  static getDerivedStateFromError(error: unknown): Partial<State> {
    return {
      error: error instanceof Error ? error : new Error("The project could not be displayed"),
    };
  }
  override componentDidCatch(error: Error): void {
    captureAutomaticException(error, "PROJECT_VIEW_RENDER_FAILED");
  }
  override render() {
    if (!this.state.error) return this.props.children;
    const draft = lookupPendingCloudDraft(this.props.userId, this.props.cloudProjectId);
    return (
      <main className="projects" role="alert">
        <h1>This project could not be displayed</h1>
        <p>{redactDiagnosticText(this.state.error)}</p>
        <p>
          {this.props.retainedNotice ??
            "The cloud history and pending edit have been retained. Try reopening the view."}
        </p>
        {draft ? <PendingDraftDownload serializedDraft={draft.serializedDraft} /> : null}
        <button type="button" onClick={this.props.onRetry}>
          Retry project view
        </button>
      </main>
    );
  }
}
