import {
  createEmptyProject,
  createProjectLedger,
  DEFAULT_IMPORT_LIMITS,
} from "@ayrical-rf/project-core";
import { LOCAL_ACTOR_ID } from "./localProjectSession";
import {
  browserProjectFiles,
  isProjectFileName,
  type ProjectFiles,
  parseProjectFile,
} from "./projectFile";
import { ledgerHead } from "./projectHead";
import { randomId, WorkingCopyStore, type WorkingCopySummary } from "./workingCopyStore";

let store: WorkingCopyStore | undefined;
let files: ProjectFiles | undefined;

/** The browser's local project store (one IndexedDB connection per document). */
export function localProjectStore(): WorkingCopyStore {
  store ??= new WorkingCopyStore();
  return store;
}

export function localProjectFiles(): ProjectFiles {
  files ??= browserProjectFiles(globalThis);
  return files;
}

/** A new, empty project: the same genesis the CLI's `project create` writes. */
export async function createLocalProject(name: string): Promise<WorkingCopySummary> {
  const ledger = createProjectLedger(
    createEmptyProject({
      projectId: randomId(),
      name: name.trim(),
      actorId: LOCAL_ACTOR_ID,
      createdAt: new Date().toISOString(),
    }),
  );
  return localProjectStore().create(ledger);
}

/**
 * Validates a project file and keeps a working copy linked to it. `handle` lets Save write back to
 * the same file in browsers with the File System Access API, but only for an `.rfstudio` file: the
 * CLI opens no other name, so the first save of, say, a hosted `.rfstudio.json` download asks where
 * to save.
 */
export async function openLocalProjectFile(file: {
  readonly name: string;
  readonly size?: number;
  readonly text: () => Promise<string>;
  readonly handle?: FileSystemFileHandle;
}): Promise<WorkingCopySummary> {
  if (file.size !== undefined && file.size > DEFAULT_IMPORT_LIMITS.maxBytes)
    throw new Error("Project files larger than 50 MiB cannot be opened.");
  const ledger = parseProjectFile(await file.text());
  return localProjectStore().create(ledger, {
    file: {
      name: file.name,
      head: ledgerHead(ledger),
      at: new Date().toISOString(),
      via: "opened",
    },
    ...(file.handle && isProjectFileName(file.name) ? { handle: file.handle } : {}),
  });
}
