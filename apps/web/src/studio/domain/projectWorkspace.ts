import type { ProjectLedger } from "@ayrical-rf/project-core";
import type { LinkTerrainProvider } from "./linkTerrainProvider";
import type { ProjectStoreInput } from "./projectStore";
import type { TerrainScope } from "./terrainPersistence";

/** Where the open document stands, for the header and the explorer footer. */
export interface DocumentStatus {
  readonly state: "saved" | "pending" | "unsaved";
  /** Header text, e.g. "Saved to cloud". */
  readonly label: string;
  /** Lower-case form for compact surfaces, e.g. "saved to cloud". */
  readonly summary: string;
}

/** The header's file button: which file command it runs and how it is labelled. */
export interface DocumentHeaderAction {
  readonly command: "file.save" | "file.saveAs";
  readonly label: string;
  readonly ariaLabel: string;
  readonly title: string;
}

/** A finished file action worth telling the user about; errors also appear as a warning. */
export interface DocumentActionResult {
  readonly ok: boolean;
  readonly message: string;
}

export interface ProjectDocument {
  readonly warning?: string;
  readonly status: DocumentStatus;
  readonly headerAction: DocumentHeaderAction;
  /** Command palette titles for Save and Save as; absent keeps the cloud wording. */
  readonly commandTitles?: { readonly save: string; readonly saveAs: string };
  readonly canSave: boolean;
  /** Resolves with a result to announce, or undefined when there is nothing to say. */
  save(): Promise<DocumentActionResult | undefined>;
  saveAs(): Promise<DocumentActionResult | undefined>;
}

export interface ProjectDocumentInput {
  /** Hold the displayed revision while a draft is being edited. */
  readonly editing?: boolean;
  readonly ledger: ProjectLedger;
  readonly projectName: string;
  readonly pending: boolean;
  readonly busy: boolean;
  readonly retryPending: () => Promise<unknown>;
}

export interface SplatStudy {
  readonly scenarioId: string;
  readonly fromSiteId: string;
  readonly toSiteId: string;
  readonly txHeightM: number;
  readonly rxHeightM: number;
  readonly frequencyMhz: number;
  readonly model: "itm" | "itwom";
}

export interface SplatResult {
  readonly pathLossDb: number;
  readonly model: SplatStudy["model"];
  readonly report: string;
  readonly warnings: readonly string[];
  readonly provenance: Record<string, unknown>;
}

export type RunSplat = (study: SplatStudy, signal: AbortSignal) => Promise<SplatResult>;

/** Present only when a server hosts the project: hosted MCP addresses and COG uploads. */
export interface HostedProject {
  readonly projectId: string;
  readonly userId: string;
}

/**
 * Everything the planner needs from where a project lives (#542).
 *
 * The planner itself is the same in both modes. `createCloudWorkspace` serves a project from a
 * signed-in Ayrical RF Studio server; the local workspace serves a browser working copy of a portable
 * project file. Mode differences live in these implementations, not in planner components.
 */
export interface ProjectWorkspace {
  /** Ledger persistence for every edit, and the actor recorded on new transactions. */
  readonly store: ProjectStoreInput;
  /** Isolates terrain caches; its `evidence` store replaces the server blob store when set. */
  readonly terrainScope: TerrainScope;
  /** Link-profile acquisition; absent means sampling uploaded project COG sources. */
  readonly terrainProvider?: LinkTerrainProvider;
  readonly hosted?: HostedProject;
  /** A single file managed by the CLI, optionally with a local terrain directory. */
  readonly cli?: { readonly runSplat: RunSplat | null };
  /** A quiet note on where the project lives, shown in the planner header. */
  readonly locationNote?: string;
  /**
   * Document status and file commands. A React hook: the planner calls it once per render, and
   * a workspace instance is fixed for the planner's lifetime.
   */
  readonly useDocument: (project: ProjectDocumentInput) => ProjectDocument;
}
