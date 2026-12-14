import {
  currentSnapshot,
  exportProjectJson,
  importProjectJson,
  type ProjectLedger,
} from "@ayrical-rf/project-core";
import { ledgerHead } from "./projectHead";

/**
 * Browser storage for local projects (#542).
 *
 * IndexedDB, not OPFS: it is available in every browser this app supports (including Safari and
 * Firefox), commits several records atomically, and can keep a File System Access handle so a
 * reopened project saves back to the same file in Chromium. Two object stores keep the recent-
 * projects list cheap: `projects` holds small summaries, `ledgers` the portable project text.
 *
 * The stored ledger is the same canonical JSON project-core exports, and every load re-validates
 * it with `importProjectJson` (schema, checksums, transaction chain). A corrupted or edited
 * working copy is refused rather than opened.
 */
export const LOCAL_PROJECTS_DATABASE = "rfstudio-local-projects";
const DATABASE_VERSION = 1;
const PROJECTS = "projects";
const LEDGERS = "ledgers";
const RECORD_SCHEMA = 1;

/** The last time this working copy and a file on disk held the same ledger. */
export interface FileLink {
  readonly name: string;
  /** `ledgerHead` of the ledger written to (or read from) the file. */
  readonly head: string;
  readonly at: string;
  /** `download`: handed to the browser's download manager, which cannot confirm the write. */
  readonly via: "file-system" | "download" | "opened";
}

export interface WorkingCopySummary {
  readonly id: string;
  readonly name: string;
  readonly projectId: string;
  readonly revision: number;
  readonly head: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly file?: FileLink;
}

interface ProjectRecord extends WorkingCopySummary {
  readonly schema: typeof RECORD_SCHEMA;
  readonly handle?: FileSystemFileHandle;
}

interface LedgerRecord {
  readonly id: string;
  readonly ledgerJson: string;
}

export interface LoadedWorkingCopy {
  readonly summary: WorkingCopySummary;
  readonly ledger: ProjectLedger;
  readonly handle?: FileSystemFileHandle;
}

/** Another tab (or window) changed this working copy after this one last read it. */
export class WorkingCopyConflictError extends Error {
  constructor() {
    super(
      "This project changed in another tab or window. Reload it to continue from the stored version.",
    );
    this.name = "WorkingCopyConflictError";
  }
}

/**
 * A random UUID. `crypto.randomUUID` exists only in secure contexts, and a static host on a LAN
 * may serve this app over plain HTTP, where `getRandomValues` still works.
 */
export function randomId(): string {
  const crypto = globalThis.crypto;
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function summaryOf(record: ProjectRecord): WorkingCopySummary {
  const { schema: _schema, handle: _handle, ...summary } = record;
  return summary;
}

function describe(ledger: ProjectLedger) {
  const state = currentSnapshot(ledger).state;
  return {
    name: state.project.name,
    projectId: state.project.id,
    revision: currentSnapshot(ledger).revision,
    head: ledgerHead(ledger),
  };
}

/**
 * Stores a project summary, keeping its file handle where the browser can store one. A handle
 * only spares a save picker; when it cannot be cloned the record is kept without it.
 */
function putProject(projects: IDBObjectStore, record: ProjectRecord): void {
  try {
    projects.put(record);
  } catch (error) {
    if ((error as { name?: unknown } | null)?.name !== "DataCloneError" || !record.handle)
      throw error;
    const { handle: _handle, ...withoutHandle } = record;
    projects.put(withoutHandle);
  }
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Browser storage request failed"));
  });
}

function storageError(error: unknown): Error {
  if (error instanceof WorkingCopyConflictError) return error;
  const name = error instanceof DOMException ? error.name : undefined;
  if (name === "QuotaExceededError")
    return new Error(
      "Browser storage is full. Save this project to a file, then remove projects you no longer need from this browser.",
      { cause: error },
    );
  return new Error(
    `Browser storage refused the change${error instanceof Error && error.message ? ` (${error.message})` : ""}.`,
    { cause: error },
  );
}

export class WorkingCopyStore {
  private database: Promise<IDBDatabase> | undefined;

  constructor(
    private readonly factory: IDBFactory = globalThis.indexedDB,
    private readonly databaseName = LOCAL_PROJECTS_DATABASE,
  ) {}

  private open(): Promise<IDBDatabase> {
    if (!this.factory)
      return Promise.reject(new Error("This browser does not provide IndexedDB storage."));
    this.database ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = this.factory.open(this.databaseName, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(PROJECTS))
          database.createObjectStore(PROJECTS, { keyPath: "id" });
        if (!database.objectStoreNames.contains(LEDGERS))
          database.createObjectStore(LEDGERS, { keyPath: "id" });
      };
      request.onsuccess = () => {
        const database = request.result;
        // A newer version in another tab takes precedence; reopen on next use.
        database.onversionchange = () => {
          database.close();
          this.database = undefined;
        };
        // Closed by the browser (site data cleared, or a lost connection): reopen on next use.
        database.onclose = () => {
          this.database = undefined;
        };
        resolve(database);
      };
      request.onerror = () => {
        this.database = undefined;
        reject(storageError(request.error));
      };
      request.onblocked = () => {
        this.database = undefined;
        reject(new Error("Close other Ayrical RF Studio tabs, then try again."));
      };
    });
    return this.database;
  }

  /**
   * Starts a transaction and hands it to `use` synchronously, so requests are issued while it is
   * active. Reopens once if the cached connection was closed without notice (some browsers drop
   * it without firing `close`).
   */
  private async withTransaction<R>(
    stores: string[],
    mode: IDBTransactionMode,
    use: (transaction: IDBTransaction) => R,
  ): Promise<R> {
    const options: IDBTransactionOptions | undefined =
      mode === "readwrite" ? { durability: "strict" } : undefined;
    const database = await this.open();
    let transaction: IDBTransaction;
    try {
      transaction = database.transaction(stores, mode, options);
    } catch (error) {
      if ((error as { name?: unknown } | null)?.name !== "InvalidStateError") throw error;
      this.database = undefined;
      return use((await this.open()).transaction(stores, mode, options));
    }
    return use(transaction);
  }

  /**
   * Runs `work` in one transaction and resolves with the value passed to `finish` once the
   * transaction has committed. `work` issues requests synchronously or from IndexedDB callbacks;
   * `fail` (or throwing synchronously) aborts every write and rejects with that error.
   */
  private async transact<T>(
    mode: IDBTransactionMode,
    work: (
      stores: { projects: IDBObjectStore; ledgers: IDBObjectStore },
      finish: (value: T) => void,
      fail: (error: unknown) => void,
    ) => void,
  ): Promise<T> {
    return this.withTransaction([PROJECTS, LEDGERS], mode, (transaction) =>
      this.run(transaction, work),
    );
  }

  private run<T>(
    transaction: IDBTransaction,
    work: (
      stores: { projects: IDBObjectStore; ledgers: IDBObjectStore },
      finish: (value: T) => void,
      fail: (error: unknown) => void,
    ) => void,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let result: T | undefined;
      let failure: unknown;
      transaction.oncomplete = () => resolve(result as T);
      transaction.onabort = () => reject(storageError(failure ?? transaction.error));
      transaction.onerror = () => undefined;
      const fail = (error: unknown) => {
        failure = error;
        transaction.abort();
      };
      try {
        work(
          {
            projects: transaction.objectStore(PROJECTS),
            ledgers: transaction.objectStore(LEDGERS),
          },
          (value) => {
            result = value;
          },
          fail,
        );
      } catch (error) {
        fail(error);
      }
    });
  }

  async list(): Promise<WorkingCopySummary[]> {
    const records = await this.withTransaction([PROJECTS], "readonly", (transaction) =>
      requestResult<ProjectRecord[]>(transaction.objectStore(PROJECTS).getAll()),
    );
    return records
      .filter((record) => record.schema === RECORD_SCHEMA)
      .map(summaryOf)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  }

  /** Stores a new working copy of a validated ledger and returns its summary. */
  async create(
    ledger: ProjectLedger,
    options: { readonly file?: FileLink; readonly handle?: FileSystemFileHandle } = {},
  ): Promise<WorkingCopySummary> {
    const ledgerJson = exportProjectJson(ledger);
    const now = new Date().toISOString();
    const record: ProjectRecord = {
      schema: RECORD_SCHEMA,
      id: randomId(),
      ...describe(ledger),
      createdAt: now,
      updatedAt: now,
      ...(options.file ? { file: options.file } : {}),
      ...(options.handle ? { handle: options.handle } : {}),
    };
    await this.transact<void>("readwrite", ({ projects, ledgers }) => {
      putProject(projects, record);
      ledgers.add({ id: record.id, ledgerJson } satisfies LedgerRecord);
    });
    void requestPersistentStorage();
    return summaryOf(record);
  }

  /** Reads and re-validates a working copy. Undefined when it does not exist. */
  async load(id: string): Promise<LoadedWorkingCopy | undefined> {
    const { record, ledgerRecord } = await this.transact<{
      record: ProjectRecord | undefined;
      ledgerRecord: LedgerRecord | undefined;
    }>("readonly", ({ projects, ledgers }, finish) => {
      const recordRequest = projects.get(id);
      const ledgerRequest = ledgers.get(id);
      ledgerRequest.onsuccess = () =>
        finish({
          record: recordRequest.result as ProjectRecord | undefined,
          ledgerRecord: ledgerRequest.result as LedgerRecord | undefined,
        });
    });
    if (!record) return undefined;
    if (record.schema !== RECORD_SCHEMA || !ledgerRecord)
      throw new Error("This browser's copy of the project is incomplete and cannot be opened.");
    let ledger: ProjectLedger;
    try {
      ledger = importProjectJson(ledgerRecord.ledgerJson);
    } catch (error) {
      throw new Error(
        `This browser's copy of the project failed validation and was not opened: ${error instanceof Error ? error.message : "unknown error"}`,
        { cause: error },
      );
    }
    if (ledgerHead(ledger) !== record.head)
      throw new Error(
        "This browser's copy of the project does not match its recorded revision and was not opened.",
      );
    return {
      summary: summaryOf(record),
      ledger,
      ...(record.handle ? { handle: record.handle } : {}),
    };
  }

  /**
   * Replaces the stored ledger, but only if the stored head is still `expectedHead`, so an edit
   * made in another tab is never silently overwritten.
   */
  async commit(
    id: string,
    expectedHead: string,
    ledger: ProjectLedger,
    ledgerJson: string,
  ): Promise<WorkingCopySummary> {
    const updatedAt = new Date().toISOString();
    return this.update(
      id,
      expectedHead,
      (record) => ({ ...record, ...describe(ledger), updatedAt }),
      {
        id,
        ledgerJson,
      },
    );
  }

  /** Records that the ledger with `file.head` is now also in a file. */
  async linkFile(
    id: string,
    file: FileLink,
    handle?: FileSystemFileHandle,
  ): Promise<WorkingCopySummary> {
    return this.update(id, undefined, (record) => {
      const { handle: previous, ...rest } = record;
      const kept = handle ?? (file.via === "file-system" ? previous : undefined);
      return { ...rest, file, ...(kept ? { handle: kept } : {}) };
    });
  }

  /**
   * Deletes a working copy, but only if it is still in the state the user confirmed removing
   * (`expected`, from the list they saw): an edit or save in another tab since then is refused
   * with `WorkingCopyConflictError` rather than deleted unseen.
   */
  async remove(id: string, expected: Pick<WorkingCopySummary, "head" | "file">): Promise<void> {
    await this.transact<void>("readwrite", ({ projects, ledgers }, _finish, fail) => {
      const request = projects.get(id);
      request.onsuccess = () => {
        try {
          const record = request.result as ProjectRecord | undefined;
          if (!record) return;
          if (
            record.head !== expected.head ||
            record.file?.head !== expected.file?.head ||
            record.file?.via !== expected.file?.via
          )
            return fail(new WorkingCopyConflictError());
          projects.delete(id);
          ledgers.delete(id);
        } catch (error) {
          fail(error);
        }
      };
    });
  }

  private async update(
    id: string,
    expectedHead: string | undefined,
    change: (record: ProjectRecord) => ProjectRecord,
    ledgerRecord?: LedgerRecord,
  ): Promise<WorkingCopySummary> {
    return this.transact<WorkingCopySummary>("readwrite", ({ projects, ledgers }, finish, fail) => {
      const request = projects.get(id);
      request.onsuccess = () => {
        try {
          const record = request.result as ProjectRecord | undefined;
          if (!record) return fail(new Error("This project is no longer stored in this browser."));
          if (expectedHead !== undefined && record.head !== expectedHead)
            return fail(new WorkingCopyConflictError());
          const next = change(record);
          putProject(projects, next);
          if (ledgerRecord) ledgers.put(ledgerRecord);
          finish(summaryOf(next));
        } catch (error) {
          fail(error);
        }
      };
    });
  }
}

/** Asks the browser not to evict local projects under storage pressure. Best effort. */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    const storage = globalThis.navigator?.storage;
    if (!storage?.persist) return false;
    if (await storage.persisted?.()) return true;
    return await storage.persist();
  } catch {
    return false;
  }
}
