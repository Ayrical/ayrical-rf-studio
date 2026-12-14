import { exportProjectJson, type ProjectLedger } from "@ayrical-rf/project-core";
import { downloadProjectLedger } from "./projectDownload";
import type { ProjectDocument, ProjectDocumentInput, ProjectWorkspace } from "./projectWorkspace";

export interface CloudWorkspaceInput {
  readonly initialLedger: ProjectLedger;
  readonly cloudProjectId: string;
  readonly orgId: string;
  readonly userId: string;
}

function cloudDocument(project: ProjectDocumentInput): ProjectDocument {
  return {
    status: project.pending
      ? { state: "pending", label: "Change awaiting confirmation", summary: "cloud save pending" }
      : { state: "saved", label: "Saved to cloud", summary: "saved to cloud" },
    headerAction: {
      command: "file.saveAs",
      label: "Download",
      ariaLabel: "Download project",
      title: "Download portable project",
    },
    // Every accepted edit is already in cloud history; Save only re-sends a pending edit.
    canSave: project.pending && !project.busy,
    save: async () => {
      // Outcomes already surface through the pending-edit banner.
      await project.retryPending();
      return undefined;
    },
    saveAs: async () => {
      downloadProjectLedger(exportProjectJson(project.ledger), project.projectName);
      return undefined;
    },
  };
}

/** A project in a signed-in organization on an Ayrical RF Studio server. */
export function createCloudWorkspace(input: CloudWorkspaceInput): ProjectWorkspace {
  return {
    store: {
      initialLedger: input.initialLedger,
      cloudProjectId: input.cloudProjectId,
      orgId: input.orgId,
      userId: input.userId,
    },
    terrainScope: { projectId: input.cloudProjectId, userId: input.userId },
    hosted: { projectId: input.cloudProjectId, userId: input.userId },
    useDocument: cloudDocument,
  };
}
