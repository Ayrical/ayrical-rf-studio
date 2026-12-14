import { lazy, Suspense, useEffect, useState } from "react";
import { AppErrorBoundary } from "../studio/components/AppErrorBoundary";
import type { ProjectWorkspace } from "../studio/domain/projectWorkspace";
import { connectCliWorkspace } from "./cliWorkspace";
import { LOCAL_ACTOR_ID } from "./localProjectSession";

const Studio = lazy(() => import("../studio/Studio"));
const GRANT_KEY = "rf-studio.workspace";

function readGrant() {
  if (!["127.0.0.1", "localhost", "[::1]"].includes(window.location.hostname))
    throw new Error("Open the local workspace address printed by rf-studio serve.");
  const grant = window.location.hash.slice(1);
  if (grant) {
    window.history.replaceState(window.history.state, "", window.location.pathname);
    sessionStorage.setItem(GRANT_KEY, grant);
  }
  const stored = grant || sessionStorage.getItem(GRANT_KEY);
  if (!stored) throw new Error("Open the workspace link printed by rf-studio serve.");
  return stored;
}

export default function CliProjectEditor() {
  const [workspace, setWorkspace] = useState<ProjectWorkspace>();
  const [error, setError] = useState<string>();
  const [reload, setReload] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: retry reconnects to the CLI process.
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function open() {
      setWorkspace(undefined);
      setError(undefined);
      try {
        const connected = await connectCliWorkspace(readGrant(), signal);
        if (!signal.aborted) setWorkspace(connected);
      } catch (error) {
        if (!signal.aborted)
          setError(error instanceof Error ? error.message : "Could not open the CLI workspace.");
      }
    }
    void open();
    return () => controller.abort();
  }, [reload]);
  const retry = () => setReload((value) => value + 1);
  if (error)
    return (
      <main className="page-body">
        <p className="notice notice--error" role="alert">
          {error}
        </p>
        <button type="button" className="button" onClick={retry}>
          Reconnect
        </button>
      </main>
    );
  if (!workspace) return <p className="loading">Opening the CLI workspace…</p>;
  return (
    <AppErrorBoundary
      userId={LOCAL_ACTOR_ID}
      cloudProjectId={workspace.terrainScope.projectId}
      retainedNotice="Reopen the file to see changes confirmed by the CLI."
      onRetry={retry}
    >
      <Suspense fallback={<p className="loading">Loading planner…</p>}>
        <Studio workspace={workspace} canEdit />
      </Suspense>
    </AppErrorBoundary>
  );
}
