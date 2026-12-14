import {
  DEFAULT_IMPORT_LIMITS,
  exportProjectJson,
  importProjectJson,
  type ProjectLedger,
} from "@ayrical-rf/project-core";
import { downloadTextFile, safeFileStem } from "../studio/domain/projectDownload";
import { isLedgerPrefix } from "./projectHead";

/**
 * Portable project files, exactly as the CLI and local MCP server read and write them: the final
 * extension `.rfstudio` (the CLI's `open` refuses any other), pretty-printed canonical JSON from
 * project-core's `exportProjectJson(ledger, true)`, and the same `importProjectJson` validation
 * and 50 MiB default limit on the way in.
 */
export const PROJECT_FILE_EXTENSION = ".rfstudio";
export const PROJECT_MEDIA_TYPE = "application/vnd.rfstudio.project+json";
/** Download names from an Ayrical RF Studio server (`.rfstudio.json`) are accepted on open. */
export const PROJECT_FILE_ACCEPT = ".rfstudio,.json,application/json";

export function serializeProjectFile(ledger: ProjectLedger): string {
  return exportProjectJson(ledger, true);
}

export function parseProjectFile(text: string): ProjectLedger {
  return importProjectJson(text);
}

export function projectFileName(projectName: string): string {
  return `${safeFileStem(projectName)}${PROJECT_FILE_EXTENSION}`;
}

export function isProjectFileName(name: string): boolean {
  return name.toLowerCase().endsWith(PROJECT_FILE_EXTENSION);
}

/** A name for a separate copy, so Save as does not suggest the file that refused the save. */
export function separateCopyName(fileName: string): string {
  const stem = isProjectFileName(fileName)
    ? fileName.slice(0, -PROJECT_FILE_EXTENSION.length)
    : fileName;
  return `${stem} (browser copy)${PROJECT_FILE_EXTENSION}`;
}

/**
 * The CLI, the MCP server and Open all refuse project files over the import limit, so a file that
 * large is not written in the first place.
 */
export function assertWithinProjectFileLimit(text: string): void {
  if (new TextEncoder().encode(text).byteLength > DEFAULT_IMPORT_LIMITS.maxBytes)
    throw new Error(
      "This project is larger than 50 MiB, the most the CLI and Studio can open, so it was not saved. Your work is still in this browser.",
    );
}

/** The file on disk no longer holds this project's history, so saving over it would lose work. */
export class ProjectFileChangedError extends Error {
  constructor(fileName: string, detail: string) {
    super(
      `${fileName} changed on disk since it was opened or last saved here (${detail}). Nothing was written. Use Save as to write a separate copy under a new name.`,
    );
    this.name = "ProjectFileChangedError";
  }
}

/** Save as chose a file that holds other project history; replacing it would lose that work. */
export class ProjectFileInUseError extends Error {
  constructor(fileName: string) {
    super(
      `${fileName} holds project history that is not in this copy. Nothing was written. Choose a different file name.`,
    );
    this.name = "ProjectFileInUseError";
  }
}

export interface OpenedProjectFile {
  readonly name: string;
  readonly text: string;
  readonly handle?: FileSystemFileHandle;
}

/**
 * Disk access for local projects. The browser implementation uses the File System Access API
 * where it exists (Chromium) and reports `canWriteFiles: false` elsewhere, where the UI falls back
 * to a file input for opening and a download for saving.
 */
export interface ProjectFiles {
  readonly canWriteFiles: boolean;
  /** Shows the open picker. Undefined when the user cancels. */
  open(): Promise<OpenedProjectFile | undefined>;
  /**
   * Shows the save picker and writes. Undefined when the user cancels. Refuses to replace a project
   * file that is not an earlier (or the same) state of `ledger`.
   */
  saveAs(
    suggestedName: string,
    text: string,
    ledger: ProjectLedger,
  ): Promise<FileSystemFileHandle | undefined>;
  /**
   * Overwrites a previously opened or saved file. Refuses when the file on disk is not an earlier
   * (or the same) state of `ledger`, so a change made by the CLI or another editor is never lost.
   */
  write(handle: FileSystemFileHandle, text: string, ledger: ProjectLedger): Promise<void>;
  download(fileName: string, text: string): void;
}

const PICKER_TYPES = [
  {
    description: "Ayrical RF Studio project",
    accept: { "application/json": [PROJECT_FILE_EXTENSION, ".json"] },
  },
] as const;
const SAVE_PICKER_TYPES = [
  {
    description: "Ayrical RF Studio project",
    accept: { "application/json": [PROJECT_FILE_EXTENSION] },
  },
] as const;

interface FileSystemAccessWindow {
  showOpenFilePicker(options: object): Promise<FileSystemFileHandle[]>;
  showSaveFilePicker(options: object): Promise<FileSystemFileHandle>;
}
interface PermissionedHandle {
  queryPermission?(descriptor: { mode: "readwrite" }): Promise<PermissionState>;
  requestPermission?(descriptor: { mode: "readwrite" }): Promise<PermissionState>;
}

function fileSystemAccess(scope: object): FileSystemAccessWindow | undefined {
  return "showOpenFilePicker" in scope && "showSaveFilePicker" in scope
    ? (scope as FileSystemAccessWindow)
    : undefined;
}

function cancelled(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

async function requireWritePermission(handle: FileSystemFileHandle): Promise<void> {
  const permissioned = handle as FileSystemFileHandle & PermissionedHandle;
  const descriptor = { mode: "readwrite" } as const;
  if ((await permissioned.queryPermission?.(descriptor)) === "granted") return;
  const answer = await permissioned.requestPermission?.(descriptor);
  if (answer !== undefined && answer !== "granted")
    throw new Error(`Permission to save ${handle.name} was not granted. Nothing was written.`);
}

/** Writes through a swap file (replaced on close), then reads the file back to confirm it. */
async function writeAndVerify(handle: FileSystemFileHandle, text: string): Promise<void> {
  const writable = await handle.createWritable();
  try {
    await writable.write(text);
    await writable.close();
  } catch (error) {
    await writable.abort().catch(() => undefined);
    throw error;
  }
  const written = await (await handle.getFile()).text();
  if (written !== text)
    throw new Error(
      `${handle.name} did not read back as written. Your work is still in this browser; save again or use Save as.`,
    );
}

export async function assertDiskIsEarlierState(
  fileName: string,
  diskText: string,
  ledger: ProjectLedger,
): Promise<void> {
  let disk: ProjectLedger;
  try {
    disk = parseProjectFile(diskText);
  } catch {
    throw new ProjectFileChangedError(
      fileName,
      "it is no longer a valid Ayrical RF Studio project",
    );
  }
  if (!isLedgerPrefix(disk, ledger))
    throw new ProjectFileChangedError(fileName, "its history differs from this copy");
}

/**
 * The picker confirms replacing an existing file, but not what it holds. Another project, or a
 * later or diverged state of this one (say, after the CLI edited it), is refused. A file that is
 * not an Ayrical RF Studio project is the user's explicit choice to replace.
 */
async function assertMayReplace(
  handle: FileSystemFileHandle,
  text: string,
  ledger: ProjectLedger,
): Promise<void> {
  let existing: string;
  try {
    existing = await (await handle.getFile()).text();
  } catch {
    return; // A new file.
  }
  if (existing === "" || existing === text) return;
  let disk: ProjectLedger;
  try {
    disk = parseProjectFile(existing);
  } catch {
    return;
  }
  if (!isLedgerPrefix(disk, ledger)) throw new ProjectFileInUseError(handle.name);
}

export function browserProjectFiles(scope: object = globalThis): ProjectFiles {
  const access = fileSystemAccess(scope);
  return {
    canWriteFiles: access !== undefined,
    async open() {
      if (!access)
        throw new Error("This browser cannot open files directly; choose a file instead.");
      try {
        const [handle] = await access.showOpenFilePicker({ types: PICKER_TYPES, multiple: false });
        if (!handle) return undefined;
        const file = await handle.getFile();
        return { name: file.name, text: await file.text(), handle };
      } catch (error) {
        if (cancelled(error)) return undefined;
        throw error;
      }
    },
    async saveAs(suggestedName, text, ledger) {
      if (!access) throw new Error("This browser cannot save files directly; download instead.");
      let handle: FileSystemFileHandle;
      try {
        handle = await access.showSaveFilePicker({ suggestedName, types: SAVE_PICKER_TYPES });
      } catch (error) {
        if (cancelled(error)) return undefined;
        throw error;
      }
      await requireWritePermission(handle);
      await assertMayReplace(handle, text, ledger);
      await writeAndVerify(handle, text);
      return handle;
    },
    async write(handle, text, ledger) {
      await requireWritePermission(handle);
      let diskText: string;
      try {
        diskText = await (await handle.getFile()).text();
      } catch {
        throw new ProjectFileChangedError(handle.name, "it was moved, renamed or deleted");
      }
      if (diskText !== text) await assertDiskIsEarlierState(handle.name, diskText, ledger);
      await writeAndVerify(handle, text);
    },
    download(fileName, text) {
      downloadTextFile(text, fileName, PROJECT_MEDIA_TYPE);
    },
  };
}
