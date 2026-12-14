import type {
  ImportFormat,
  ImportInspection,
  ImportPreview,
  ImportSource,
  KmlMigrationPreview,
  LppMigrationPreview,
} from "@ayrical-rf/import-core";

/*
 * Session-scoped persistence for the import wizard (plan item 10). ImportPanel
 * unmounts on close, which used to destroy a multi-step CSV/GeoJSON mapping. This
 * in-memory store (session only, never written to disk) keeps the wizard's state so
 * reopening resumes exactly where the user left off — so Escape needs no confirm,
 * because nothing is lost. An explicit Cancel clears the draft; so does a completed
 * import. Keyed by project + scenario so an unrelated project never resumes a
 * stranger's draft.
 */

export interface ImportSessionSnapshot {
  fileName: string;
  format: ImportFormat | undefined;
  source: ImportSource | undefined;
  inspection: ImportInspection | undefined;
  kmlMigration: KmlMigrationPreview | undefined;
  lppMigration: LppMigrationPreview | undefined;
  mapping: unknown;
  preview: ImportPreview | undefined;
  previewRevision: number | undefined;
  previewScenarioId: string | undefined;
  reason: string;
  parentIds: Record<string, string>;
  deviceRole: string;
  addressRole: string;
  missingInterfaceKind: string;
}

const store = new Map<string, ImportSessionSnapshot>();

export function importSessionKey(projectId: string, scenarioId: string): string {
  return `${projectId}::${scenarioId}`;
}

/** A snapshot is worth resuming only if the user actually selected a file. */
export function snapshotIsResumable(snapshot: ImportSessionSnapshot | undefined): boolean {
  return Boolean(snapshot?.fileName);
}

export function loadImportSession(key: string): ImportSessionSnapshot | undefined {
  return store.get(key);
}

export function saveImportSession(key: string, snapshot: ImportSessionSnapshot): void {
  if (snapshotIsResumable(snapshot)) store.set(key, snapshot);
  else store.delete(key);
}

export function clearImportSession(key: string): void {
  store.delete(key);
}
