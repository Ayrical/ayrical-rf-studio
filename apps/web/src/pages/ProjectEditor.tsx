import type { ProjectSummary } from "@ayrical-rf/cloud-api";
import type { ProjectLedger } from "@ayrical-rf/project-core";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import { fetchProject, isUnauthorized } from "../api/client";
import { AppFrame } from "../components/AppShell";
import { canEditProjects } from "../domain/agentConnection";
import { useSession, useSignedInSession } from "../session";
import { AppErrorBoundary } from "../studio/components/AppErrorBoundary";
import { PendingDraftDownload } from "../studio/components/PendingDraftDownload";
import { loadCloudProjectLedger } from "../studio/domain/cloudProject";
import { lookupPendingCloudDraft } from "../studio/domain/cloudProjectSession";
import { createCloudWorkspace } from "../studio/domain/cloudWorkspace";

const Studio = lazy(() => import("../studio/Studio"));
interface Loaded {
  summary: ProjectSummary;
  ledger: ProjectLedger;
}

export default function ProjectEditor() {
  const { projectId = "" } = useParams();
  const me = useSignedInSession();
  const { forgetSession } = useSession();
  const [reload, setReload] = useState(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: reload explicitly re-verifies cloud history after a render failure.
  useEffect(() => {
    const controller = new AbortController();
    setLoaded(null);
    setError(undefined);
    Promise.all([
      fetchProject(projectId, controller.signal, me.user.id),
      loadCloudProjectLedger(projectId, controller.signal, me.user.id),
    ])
      .then(([summary, ledger]) => {
        if (!controller.signal.aborted) setLoaded({ summary, ledger });
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        if (isUnauthorized(cause) && !lookupPendingCloudDraft(me.user.id, projectId))
          forgetSession();
        else
          setError(
            cause instanceof Error
              ? cause.message
              : "The complete project history could not be loaded.",
          );
      });
    return () => controller.abort();
  }, [projectId, me.user.id, forgetSession, reload]);
  const orgId = loaded?.summary.orgId;
  const workspace = useMemo(
    () =>
      loaded && orgId
        ? createCloudWorkspace({
            initialLedger: loaded.ledger,
            cloudProjectId: projectId,
            orgId,
            userId: me.user.id,
          })
        : undefined,
    [loaded, orgId, projectId, me.user.id],
  );
  const retainedDraft = lookupPendingCloudDraft(me.user.id, projectId);
  if (error)
    return (
      <AppFrame>
        <main className="page-body">
          <p role="alert" className="notice notice--error">
            {error}
          </p>
          {retainedDraft ? (
            <p>
              A pending draft from this session is retained. Download it before leaving or
              reloading.
              <PendingDraftDownload serializedDraft={retainedDraft.serializedDraft} />{" "}
              <a href="/sign-in" target="_blank" rel="noreferrer">
                Sign in in another tab
              </a>
            </p>
          ) : null}
          <Link to="/app">Back to projects</Link>
        </main>
      </AppFrame>
    );
  if (!loaded || !workspace)
    return (
      <AppFrame>
        <p className="loading">Loading and verifying project history…</p>
      </AppFrame>
    );
  const org = me.organizations.find((org) => org.id === loaded.summary.orgId);
  if (!org)
    return (
      <AppFrame>
        <main className="page-body">
          <p role="alert" className="notice notice--error">
            This organization is no longer available to your account.
          </p>
          <Link to="/app">Back to projects</Link>
        </main>
      </AppFrame>
    );
  const canEdit = canEditProjects(org);
  return (
    <AppErrorBoundary
      onRetry={() => {
        setLoaded(null);
        setReload((value) => value + 1);
      }}
      userId={me.user.id}
      cloudProjectId={projectId}
      key={`${me.user.id}:${org.id}:${projectId}`}
    >
      <Suspense fallback={<p className="loading">Loading planner…</p>}>
        <Studio
          key={`${me.user.id}:${org.id}:${projectId}`}
          workspace={workspace}
          canEdit={canEdit}
        />
      </Suspense>
    </AppErrorBoundary>
  );
}
