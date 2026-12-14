import { lazy, Suspense, useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { AppErrorBoundary } from "../studio/components/AppErrorBoundary";
import { LOCAL_ACTOR_ID } from "./localProjectSession";
import { localProjectFiles, localProjectStore } from "./localServices";
import { createLocalWorkspace, type LocalWorkspace } from "./localWorkspace";

const Studio = lazy(() => import("../studio/Studio"));

/** Opens a browser working copy in the planner, after re-validating its stored ledger. */
export default function LocalProjectEditor() {
  const { workingCopyId = "" } = useParams();
  const [reload, setReload] = useState(0);
  const [workspace, setWorkspace] = useState<LocalWorkspace>();
  const [error, setError] = useState<string>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: reload re-reads the stored copy after a render failure.
  useEffect(() => {
    let current = true;
    setWorkspace(undefined);
    setError(undefined);
    const store = localProjectStore();
    store
      .load(workingCopyId)
      .then((workingCopy) => {
        if (!current) return;
        if (!workingCopy) {
          setError("This project is not stored in this browser.");
          return;
        }
        setWorkspace(createLocalWorkspace({ store, files: localProjectFiles(), workingCopy }));
      })
      .catch((cause: unknown) => {
        if (current)
          setError(cause instanceof Error ? cause.message : "The project could not be opened.");
      });
    return () => {
      current = false;
    };
  }, [workingCopyId, reload]);

  if (error)
    return (
      <div className="app-frame">
        <main className="page-body">
          <p role="alert" className="notice notice--error">
            {error}
          </p>
          <Link to="/app">Back to projects</Link>
        </main>
      </div>
    );
  if (!workspace)
    return (
      <div className="app-frame">
        <p className="loading">Loading and verifying project history…</p>
      </div>
    );
  return (
    <AppErrorBoundary
      userId={LOCAL_ACTOR_ID}
      cloudProjectId={workingCopyId}
      retainedNotice="Every change is stored in this browser. Try reopening the view."
      onRetry={() => setReload((value) => value + 1)}
      key={workingCopyId}
    >
      <Suspense fallback={<p className="loading">Loading planner…</p>}>
        <Studio key={workingCopyId} workspace={workspace} canEdit />
      </Suspense>
    </AppErrorBoundary>
  );
}
