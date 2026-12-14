import { useEffect, useMemo, useSyncExternalStore } from "react";
import { usgsEpqsTerrainProvider } from "../studio/domain/linkTerrainProvider";
import type { ProjectDocument, ProjectWorkspace } from "../studio/domain/projectWorkspace";
import type { TerrainEvidenceStore } from "../studio/domain/terrainPersistence";
import { LocalDocument, type SaveOutcome } from "./localDocument";
import { LOCAL_ACTOR_ID, LocalProjectSession } from "./localProjectSession";
import type { ProjectFiles } from "./projectFile";
import type { LoadedWorkingCopy, WorkingCopyStore } from "./workingCopyStore";

export const LOCAL_LOCATION_NOTE = "Local — files stay on this device";

const NO_SERVER_EVIDENCE =
  "This terrain profile's COG range evidence is stored on an Ayrical RF Studio server, which this local workspace does not use. Acquire a USGS profile or import a sampled terrain package instead.";

/** COG range evidence lives in server blob storage; a local workspace never calls a server. */
export const serverlessTerrainEvidence: TerrainEvidenceStore = {
  read: async () => {
    throw new Error(NO_SERVER_EVIDENCE);
  },
  put: async () => {
    throw new Error(NO_SERVER_EVIDENCE);
  },
};

export interface LocalWorkspace extends ProjectWorkspace {
  readonly session: LocalProjectSession;
  readonly document: LocalDocument;
}

const announce = (outcome: SaveOutcome) =>
  // Failures stay visible as the planner warning; a cancelled picker needs no message.
  outcome.ok ? outcome : undefined;

function useLocalDocument(document: LocalDocument): ProjectDocument {
  const snapshot = useSyncExternalStore(document.subscribe, document.getSnapshot);
  useEffect(() => {
    if (!snapshot.unsaved) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [snapshot.unsaved]);
  return useMemo(
    () => ({
      status: document.status(),
      headerAction: {
        command: "file.save",
        label: "Save",
        ariaLabel: "Save project",
        title: snapshot.file ? `Save to ${snapshot.file.name}` : "Save to a file",
      },
      commandTitles: { save: "Save project", saveAs: "Save project as…" },
      canSave: !snapshot.saving,
      save: () => document.save().then(announce),
      saveAs: () => document.saveAs().then(announce),
    }),
    [document, snapshot],
  );
}

/**
 * The planner workspace for a browser working copy of a portable project file (#542). It needs
 * no account and makes no request to the serving origin: edits go to IndexedDB, files to disk.
 */
export function createLocalWorkspace(input: {
  readonly store: WorkingCopyStore;
  readonly files: ProjectFiles;
  readonly workingCopy: LoadedWorkingCopy;
}): LocalWorkspace {
  const { store, files, workingCopy } = input;
  const session = new LocalProjectSession(
    (head, ledger, json) => store.commit(workingCopy.summary.id, head, ledger, json),
    workingCopy.ledger,
  );
  const document = new LocalDocument(store, session, files, workingCopy);
  return {
    session,
    document,
    store: { session, actorId: LOCAL_ACTOR_ID },
    terrainScope: {
      projectId: `local:${workingCopy.summary.id}`,
      userId: LOCAL_ACTOR_ID,
      evidence: serverlessTerrainEvidence,
    },
    // Public terrain comes from its publisher, not from us (ADR 0008 §6).
    terrainProvider: usgsEpqsTerrainProvider(),
    locationNote: LOCAL_LOCATION_NOTE,
    useDocument: () => useLocalDocument(document),
  };
}
