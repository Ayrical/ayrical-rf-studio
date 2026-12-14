import { currentSnapshot } from "@ayrical-rf/project-core";
import type { DocumentStatus } from "../studio/domain/projectWorkspace";
import type { LocalProjectSession } from "./localProjectSession";
import {
  assertWithinProjectFileLimit,
  isProjectFileName,
  ProjectFileChangedError,
  type ProjectFiles,
  projectFileName,
  separateCopyName,
  serializeProjectFile,
} from "./projectFile";
import { ledgerHead } from "./projectHead";
import type { FileLink, LoadedWorkingCopy, WorkingCopyStore } from "./workingCopyStore";

export interface LocalDocumentSnapshot {
  /** The file this working copy was last opened from or saved to. */
  readonly file: FileLink | undefined;
  readonly hasFileHandle: boolean;
  readonly saving: boolean;
  /** The working copy holds changes that are not in the linked file (or there is no file). */
  readonly unsaved: boolean;
}

export type SaveOutcome =
  | { readonly ok: true; readonly message: string }
  | { readonly ok: false; readonly message: string; readonly cancelled?: boolean };

/**
 * The link between a browser working copy and a project file on disk (#542).
 *
 * Every edit is already stored in the browser; "unsaved" means the file on disk is behind. Save
 * writes back to the opened or last saved file where the browser allows it, after checking that
 * the file still holds an earlier state of this project. Otherwise it asks where to save, or, in
 * browsers without the File System Access API, downloads a new copy.
 */
export class LocalDocument {
  private snapshot: LocalDocumentSnapshot;
  private handle: FileSystemFileHandle | undefined;
  /** The linked file refused the last save because it changed on disk. */
  private fileChanged = false;
  private readonly workingCopyId: string;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly store: WorkingCopyStore,
    private readonly session: LocalProjectSession,
    private readonly files: ProjectFiles,
    workingCopy: Pick<LoadedWorkingCopy, "summary" | "handle">,
  ) {
    this.workingCopyId = workingCopy.summary.id;
    this.handle = workingCopy.handle;
    this.snapshot = this.describe(workingCopy.summary.file, false);
    session.subscribe(() => this.update(this.snapshot.file, this.snapshot.saving));
  }

  readonly getSnapshot = () => this.snapshot;

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private describe(file: FileLink | undefined, saving: boolean): LocalDocumentSnapshot {
    return {
      file,
      hasFileHandle: this.handle !== undefined,
      saving,
      unsaved: file?.head !== ledgerHead(this.session.getSnapshot().ledger),
    };
  }

  private update(file: FileLink | undefined, saving: boolean) {
    const next = this.describe(file, saving);
    const current = this.snapshot;
    if (
      next.file === current.file &&
      next.saving === current.saving &&
      next.unsaved === current.unsaved &&
      next.hasFileHandle === current.hasFileHandle
    )
      return;
    this.snapshot = next;
    for (const listener of this.listeners) listener();
  }

  status(): DocumentStatus {
    const { file, saving, unsaved } = this.snapshot;
    if (saving) return { state: "pending", label: "Saving…", summary: "saving" };
    if (!file)
      return { state: "unsaved", label: "Not saved to a file", summary: "not saved to a file" };
    if (unsaved) return { state: "unsaved", label: "Unsaved changes", summary: "unsaved changes" };
    return file.via === "download"
      ? { state: "saved", label: `Downloaded ${file.name}`, summary: "downloaded" }
      : { state: "saved", label: `Saved to ${file.name}`, summary: "saved to file" };
  }

  /** Saves to the linked file, or asks where to save when there is none. */
  save(): Promise<SaveOutcome> {
    return this.write(this.handle && this.files.canWriteFiles ? "linked" : "choose");
  }

  /** Always asks where to save (or downloads a new copy where the browser cannot ask). */
  saveAs(): Promise<SaveOutcome> {
    return this.write("choose");
  }

  private async write(target: "linked" | "choose"): Promise<SaveOutcome> {
    if (this.snapshot.saving) return { ok: false, message: "A save is already in progress." };
    const session = this.session.getSnapshot();
    if (session.busy)
      return { ok: false, message: "Wait for the last change to be stored, then save again." };
    const ledger = session.ledger;
    const text = serializeProjectFile(ledger);
    const head = ledgerHead(ledger);
    const revision = currentSnapshot(ledger).revision;
    const fallbackName = projectFileName(currentSnapshot(ledger).state.project.name);
    const linked = this.snapshot.file;
    const linkedName =
      linked && linked.via !== "download" && isProjectFileName(linked.name)
        ? linked.name
        : undefined;
    const suggestedName = linkedName
      ? this.fileChanged
        ? separateCopyName(linkedName)
        : linkedName
      : fallbackName;
    this.update(linked, true);
    let file: FileLink;
    let handle: FileSystemFileHandle | undefined;
    try {
      assertWithinProjectFileLimit(text);
      const at = new Date().toISOString();
      if (target === "linked" && this.handle) {
        handle = this.handle;
        await this.files.write(handle, text, ledger);
        file = { name: handle.name, head, at, via: "file-system" };
      } else if (this.files.canWriteFiles) {
        handle = await this.files.saveAs(suggestedName, text, ledger);
        if (!handle) {
          this.update(linked, false);
          return { ok: false, cancelled: true, message: "Save cancelled." };
        }
        file = { name: handle.name, head, at, via: "file-system" };
      } else {
        this.files.download(fallbackName, text);
        file = { name: fallbackName, head, at, via: "download" };
      }
    } catch (error) {
      if (error instanceof ProjectFileChangedError) this.fileChanged = true;
      this.update(linked, false);
      const message = error instanceof Error ? error.message : "The project could not be saved.";
      this.session.setWarning(message);
      return { ok: false, message };
    }
    // The file holds this revision. Recording that in browser storage can still fail (quota, or
    // the project was removed in another tab); then the save is reported, with that caveat.
    if (handle) this.handle = handle;
    this.fileChanged = false;
    const saved =
      file.via === "download"
        ? `Downloaded ${file.name} (revision ${revision}). The browser cannot confirm where it was saved; keep it somewhere safe.`
        : `Saved revision ${revision} to ${file.name}.`;
    try {
      const summary = await this.store.linkFile(this.workingCopyId, file, handle);
      this.update(summary.file, false);
      this.session.setWarning(undefined);
      return { ok: true, message: saved };
    } catch (error) {
      this.update(file, false);
      const message = `${saved} This browser could not record that, so the project list may still show it as unsaved${error instanceof Error ? ` (${error.message})` : ""}.`;
      this.session.setWarning(message);
      return { ok: true, message };
    }
  }
}
