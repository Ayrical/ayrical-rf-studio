import {
  canonicalEqual,
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  currentSnapshot,
  DEFAULT_IMPORT_LIMITS,
  exportProjectJson,
  type ProjectLedger,
} from "@ayrical-rf/project-core";
import { act, renderHook } from "@testing-library/react";
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";
import { useProjectStore } from "../studio/domain/projectStore";
import { LOCAL_ACTOR_ID } from "./localProjectSession";
import { createLocalWorkspace } from "./localWorkspace";
import {
  assertWithinProjectFileLimit,
  browserProjectFiles,
  ProjectFileChangedError,
  ProjectFileInUseError,
  type ProjectFiles,
  parseProjectFile,
  serializeProjectFile,
} from "./projectFile";
import { randomId, WorkingCopyConflictError, WorkingCopyStore } from "./workingCopyStore";

const NOW = "2026-10-12T12:00:00.000Z";

function newLedger(name = "North ridge backhaul"): ProjectLedger {
  return createProjectLedger(
    createEmptyProject({
      projectId: "north-ridge",
      name,
      actorId: LOCAL_ACTOR_ID,
      createdAt: NOW,
    }),
  );
}

function addSite(ledger: ProjectLedger, id: string, name: string, actorId = LOCAL_ACTOR_ID) {
  return commitTransaction(
    ledger,
    [
      {
        type: "put-entity",
        entityType: "site",
        entity: {
          id,
          name,
          location: { latitude: 39.7, longitude: -105.5 },
          scenarioId: "baseline",
          tags: [],
          provenance: { method: "manual", actorId, recordedAt: NOW },
        },
      },
    ],
    {
      transactionId: `transaction:${id}`,
      actorId,
      actorType: "human",
      occurredAt: NOW,
      expectedRevision: currentSnapshot(ledger).revision,
      reason: `Add ${name}`,
    },
  );
}

/** A disk with File System Access semantics: named files whose bytes are only replaced on close. */
class FakeDisk implements ProjectFiles {
  readonly canWriteFiles = true;
  readonly contents = new Map<string, string>();
  readonly writes: string[] = [];
  nextSaveName: string | undefined;

  handle(name: string): FileSystemFileHandle {
    const disk = this;
    return {
      kind: "file",
      name,
      async getFile() {
        const text = disk.contents.get(name);
        if (text === undefined) throw new DOMException("missing", "NotFoundError");
        return { name, text: async () => text };
      },
      async createWritable() {
        let buffered = "";
        return {
          async write(chunk: string) {
            buffered += chunk;
          },
          async close() {
            disk.contents.set(name, buffered);
            disk.writes.push(name);
          },
          async abort() {},
        };
      },
      async queryPermission() {
        return "granted";
      },
    } as unknown as FileSystemFileHandle;
  }

  async open() {
    return undefined;
  }

  readonly suggestedNames: string[] = [];

  /** The production writer, against this fake disk. The save picker picks `nextSaveName`. */
  private production() {
    return browserProjectFiles({
      showOpenFilePicker: () => undefined,
      showSaveFilePicker: async ({ suggestedName }: { suggestedName: string }) => {
        this.suggestedNames.push(suggestedName);
        return this.handle(this.nextSaveName ?? suggestedName);
      },
    });
  }

  saveAs(suggestedName: string, text: string, ledger: ProjectLedger) {
    return this.production().saveAs(suggestedName, text, ledger);
  }

  write(handle: FileSystemFileHandle, text: string, ledger: ProjectLedger) {
    return this.production().write(handle, text, ledger);
  }

  download = vi.fn();
}

async function openWorkspace(store: WorkingCopyStore, id: string, files: ProjectFiles) {
  const workingCopy = await store.load(id);
  if (!workingCopy) throw new Error("working copy missing");
  return createLocalWorkspace({ store, files, workingCopy });
}

describe("local project working copies", () => {
  it("creates, edits, saves to a file, and reopens the same validated history", async () => {
    const factory = new IDBFactory();
    const store = new WorkingCopyStore(factory);
    const disk = new FakeDisk();
    const created = await store.create(newLedger());
    expect(created).toMatchObject({ name: "North ridge backhaul", revision: 0 });
    expect(await store.list()).toEqual([created]);

    const workspace = await openWorkspace(store, created.id, disk);
    expect(workspace.document.status()).toMatchObject({
      state: "unsaved",
      label: "Not saved to a file",
    });

    await workspace.session.commit(
      addSite(workspace.session.getSnapshot().ledger, "site:a", "Site A"),
    );
    expect(currentSnapshot(workspace.session.getSnapshot().ledger).revision).toBe(1);

    await expect(workspace.document.save()).resolves.toMatchObject({ ok: true });
    const fileText = disk.contents.get("North ridge backhaul.rfstudio");
    // Byte-for-byte what the CLI and local MCP server write for this ledger.
    expect(fileText).toBe(exportProjectJson(workspace.session.getSnapshot().ledger, true));
    expect(workspace.document.status()).toEqual({
      state: "saved",
      label: "Saved to North ridge backhaul.rfstudio",
      summary: "saved to file",
    });

    await workspace.session.commit(
      addSite(workspace.session.getSnapshot().ledger, "site:b", "Site B"),
    );
    expect(workspace.document.getSnapshot().unsaved).toBe(true);
    expect(workspace.document.status().label).toBe("Unsaved changes");
    await expect(workspace.document.save()).resolves.toMatchObject({
      ok: true,
      message: "Saved revision 2 to North ridge backhaul.rfstudio.",
    });
    expect(disk.writes).toEqual(["North ridge backhaul.rfstudio", "North ridge backhaul.rfstudio"]);

    // A reload: a new store over the same database, and a new reader of the file.
    const reopened = await new WorkingCopyStore(factory).load(created.id);
    const final = workspace.session.getSnapshot().ledger;
    expect(reopened?.summary).toMatchObject({ revision: 2, file: { via: "file-system" } });
    expect(canonicalEqual(reopened?.ledger, final)).toBe(true);
    const fromFile = parseProjectFile(disk.contents.get("North ridge backhaul.rfstudio") ?? "");
    expect(canonicalEqual(fromFile, final)).toBe(true);
    expect(currentSnapshot(fromFile).state.sites.map(({ name }) => name)).toEqual([
      "Site A",
      "Site B",
    ]);
  });

  it("records edits from the planner store as reversible local transactions", async () => {
    const store = new WorkingCopyStore(new IDBFactory());
    const created = await store.create(newLedger());
    const workspace = await openWorkspace(store, created.id, new FakeDisk());
    const { result } = renderHook(() => useProjectStore(workspace.store));
    const site = currentSnapshot(
      addSite(result.current.ledger, "site:ridge", "Ridge"),
    ).state.sites.at(0);
    if (!site) throw new Error("fixture site missing");

    await act(async () => {
      const response = await result.current.applyTopologyCommands(
        [{ type: "put-entity", entityType: "site", entity: site }],
        result.current.revision,
        "Add Ridge",
      );
      expect(response).toMatchObject({ ok: true });
    });
    expect(result.current.sites.map(({ name }) => name)).toEqual(["Ridge"]);
    await act(async () => {
      await result.current.undo();
    });
    expect(result.current.sites).toEqual([]);
    expect(result.current.revision).toBe(2);

    const stored = await store.load(created.id);
    expect(stored?.ledger.transactions.map(({ actorId }) => actorId)).toEqual([
      LOCAL_ACTOR_ID,
      LOCAL_ACTOR_ID,
    ]);
    expect(stored?.ledger.transactions[1]?.revertsTransactionId).toBe(
      stored?.ledger.transactions[0]?.id,
    );
  });

  it("rejects a tampered project file and a tampered browser copy", async () => {
    const ledger = addSite(newLedger(), "site:a", "Site A");
    const text = serializeProjectFile(ledger);
    expect(() => parseProjectFile(text.replace('"Site A"', '"Site Z"'))).toThrow();

    const factory = new IDBFactory();
    const store = new WorkingCopyStore(factory);
    const created = await store.create(ledger);
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open("rfstudio-local-projects");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction("ledgers", "readwrite");
      const ledgers = transaction.objectStore("ledgers");
      const read = ledgers.get(created.id);
      read.onsuccess = () => {
        const record = read.result as { id: string; ledgerJson: string };
        ledgers.put({ ...record, ledgerJson: record.ledgerJson.replace('"Site A"', '"Site Z"') });
      };
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    database.close();
    await expect(new WorkingCopyStore(factory).load(created.id)).rejects.toThrow(
      /failed validation/,
    );
  });

  it("refuses an edit that does not append exactly one local transaction", async () => {
    const store = new WorkingCopyStore(new IDBFactory());
    const created = await store.create(newLedger());
    const workspace = await openWorkspace(store, created.id, new FakeDisk());
    const base = workspace.session.getSnapshot().ledger;

    await expect(
      workspace.session.commit(addSite(addSite(base, "site:a", "A"), "site:b", "B")),
    ).rejects.toThrow(/exactly one transaction/);
    await expect(
      workspace.session.commit(addSite(base, "site:a", "A", "user:someone-else")),
    ).rejects.toThrow(/user:local/);
    await expect(
      workspace.session.commit(addSite(newLedger("Another project"), "site:a", "A")),
    ).rejects.toThrow(/exactly one transaction/);
    expect(workspace.session.getSnapshot().ledger).toBe(base);
    expect((await store.load(created.id))?.summary.revision).toBe(0);
  });

  it("refuses to overwrite an edit made to the same project in another tab", async () => {
    const factory = new IDBFactory();
    const store = new WorkingCopyStore(factory);
    const created = await store.create(newLedger());
    const first = await openWorkspace(store, created.id, new FakeDisk());
    const second = await openWorkspace(new WorkingCopyStore(factory), created.id, new FakeDisk());

    await first.session.commit(addSite(first.session.getSnapshot().ledger, "site:a", "A"));
    const before = second.session.getSnapshot().ledger;
    const attempt = second.session.commit(addSite(before, "site:b", "B"));
    await expect(attempt).rejects.toThrow(new WorkingCopyConflictError().message);
    expect(second.session.getSnapshot().ledger).toBe(before);
    const stored = await store.load(created.id);
    expect(currentSnapshot(stored?.ledger ?? before).state.sites.map(({ id }) => id)).toEqual([
      "site:a",
    ]);
  });

  it("will not save over a file whose history changed on disk", async () => {
    const store = new WorkingCopyStore(new IDBFactory());
    const disk = new FakeDisk();
    const created = await store.create(newLedger());
    const workspace = await openWorkspace(store, created.id, disk);
    await workspace.document.save();
    const name = "North ridge backhaul.rfstudio";

    // The CLI appends its own transaction to the file while the browser also edits.
    const onDisk = parseProjectFile(disk.contents.get(name) ?? "");
    disk.contents.set(name, serializeProjectFile(addSite(onDisk, "site:cli", "From the CLI")));
    await workspace.session.commit(
      addSite(workspace.session.getSnapshot().ledger, "site:web", "From the browser"),
    );
    const outcome = await workspace.document.save();
    expect(outcome).toMatchObject({ ok: false });
    expect(outcome.message).toBe(
      new ProjectFileChangedError(name, "its history differs from this copy").message,
    );
    expect(workspace.session.getSnapshot().warning).toMatch(/changed on disk/);
    expect(parseProjectFile(disk.contents.get(name) ?? "").transactions.at(-1)?.id).toBe(
      "transaction:site:cli",
    );
    expect(workspace.document.status().label).toBe("Unsaved changes");

    // Save as suggests a separate name, and will not replace the changed file if chosen anyway.
    disk.nextSaveName = name;
    await expect(workspace.document.saveAs()).resolves.toMatchObject({
      ok: false,
      message: new ProjectFileInUseError(name).message,
    });
    expect(disk.suggestedNames.at(-1)).toBe("North ridge backhaul (browser copy).rfstudio");
    expect(parseProjectFile(disk.contents.get(name) ?? "").transactions.at(-1)?.id).toBe(
      "transaction:site:cli",
    );

    // Save as writes a separate copy and links the working copy to it.
    disk.nextSaveName = undefined;
    await expect(workspace.document.saveAs()).resolves.toMatchObject({ ok: true });
    expect(workspace.document.status().label).toBe(
      "Saved to North ridge backhaul (browser copy).rfstudio",
    );
    expect(workspace.session.getSnapshot().warning).toBeUndefined();
  });

  it("lets Save as replace an earlier state of the same project, but not another project", async () => {
    const store = new WorkingCopyStore(new IDBFactory());
    const disk = new FakeDisk();
    const created = await store.create(newLedger());
    const workspace = await openWorkspace(store, created.id, disk);
    disk.contents.set(
      "Earlier.rfstudio",
      serializeProjectFile(workspace.session.getSnapshot().ledger),
    );
    disk.contents.set(
      "Other.rfstudio",
      serializeProjectFile(addSite(newLedger("Other"), "site:x", "X")),
    );
    await workspace.session.commit(addSite(workspace.session.getSnapshot().ledger, "site:a", "A"));

    disk.nextSaveName = "Other.rfstudio";
    await expect(workspace.document.saveAs()).resolves.toMatchObject({ ok: false });
    expect(parseProjectFile(disk.contents.get("Other.rfstudio") ?? "").transactions).toHaveLength(
      1,
    );

    disk.nextSaveName = "Earlier.rfstudio";
    await expect(workspace.document.saveAs()).resolves.toMatchObject({ ok: true });
    expect(disk.contents.get("Earlier.rfstudio")).toBe(
      serializeProjectFile(workspace.session.getSnapshot().ledger),
    );
  });

  it("does not write a project file larger than the CLI can open", () => {
    expect(() =>
      assertWithinProjectFileLimit("x".repeat(DEFAULT_IMPORT_LIMITS.maxBytes + 1)),
    ).toThrow(/larger than 50 MiB/);
    expect(() => assertWithinProjectFileLimit("x".repeat(1024))).not.toThrow();
  });

  it("reports a written file as saved even if the browser cannot record it", async () => {
    const store = new WorkingCopyStore(new IDBFactory());
    const disk = new FakeDisk();
    const created = await store.create(newLedger());
    const workspace = await openWorkspace(store, created.id, disk);
    await store.remove(created.id, created);

    const outcome = await workspace.document.save();
    expect(outcome).toMatchObject({ ok: true });
    expect(outcome.message).toMatch(
      /Saved revision 0 to North ridge backhaul\.rfstudio\. This browser could not record that/,
    );
    expect(disk.contents.has("North ridge backhaul.rfstudio")).toBe(true);
  });

  it("removes a project only in the state the user confirmed", async () => {
    const factory = new IDBFactory();
    const store = new WorkingCopyStore(factory);
    const created = await store.create(newLedger());
    const listed = (await store.list())[0];
    if (!listed) throw new Error("project not listed");
    // Another tab edits after this tab listed the project.
    const other = await openWorkspace(new WorkingCopyStore(factory), created.id, new FakeDisk());
    await other.session.commit(addSite(other.session.getSnapshot().ledger, "site:a", "A"));

    await expect(store.remove(created.id, listed)).rejects.toThrow(WorkingCopyConflictError);
    expect((await store.load(created.id))?.summary.revision).toBe(1);
    const current = (await store.list())[0];
    if (!current) throw new Error("project not listed");
    await store.remove(created.id, current);
    await expect(store.load(created.id)).resolves.toBeUndefined();
  });

  it("creates ids where crypto.randomUUID is unavailable (plain HTTP)", () => {
    const real = globalThis.crypto;
    vi.stubGlobal("crypto", { getRandomValues: real.getRandomValues.bind(real) });
    try {
      expect(randomId()).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("downloads a .rfstudio copy where the browser cannot write files", async () => {
    const store = new WorkingCopyStore(new IDBFactory());
    const created = await store.create(newLedger());
    const download = vi.fn();
    const files: ProjectFiles = {
      canWriteFiles: false,
      open: async () => undefined,
      saveAs: async () => undefined,
      write: async () => undefined,
      download,
    };
    const workspace = await openWorkspace(store, created.id, files);
    await expect(workspace.document.save()).resolves.toMatchObject({ ok: true });
    expect(download).toHaveBeenCalledWith(
      "North ridge backhaul.rfstudio",
      exportProjectJson(workspace.session.getSnapshot().ledger, true),
    );
    expect(workspace.document.status()).toMatchObject({
      state: "saved",
      label: "Downloaded North ridge backhaul.rfstudio",
    });
  });
});
