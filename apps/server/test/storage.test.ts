import { createHash, randomUUID } from "node:crypto";
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createEmptyProject, createProjectLedger } from "@ayrical-rf/project-core";
import { describe, expect, it } from "vitest";
import { backupDataDir } from "../src/backup.js";
import { MIGRATIONS_DIR, MigrationError, migrate, openDatabase } from "../src/db.js";
import { FileStore, writeFileAtomicSync } from "../src/files.js";
import { LedgerStore } from "../src/ledger.js";
import { seed, tempDataDir, testStorage } from "./harness.js";

describe("database", () => {
  it("opens in WAL mode with foreign keys and durable commits", () => {
    const { db } = testStorage();
    expect(db.pragma("journal_mode", { simple: true })).toBe("wal");
    expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
    expect(db.pragma("synchronous", { simple: true })).toBe(2);
  });

  it("applies the shipped migrations in order, once", () => {
    const db = openDatabase(join(tempDataDir(), "rfstudio.sqlite"));
    try {
      const shipped = readdirSync(MIGRATIONS_DIR)
        .filter((name) => name.endsWith(".sql"))
        .sort();
      expect(migrate(db)).toEqual(shipped);
      expect(migrate(db)).toEqual([]);
      expect(
        db
          .prepare("SELECT name FROM schema_migrations ORDER BY name")
          .all()
          .map((row) => (row as { name: string }).name),
      ).toEqual(shipped);
    } finally {
      db.close();
    }
  });

  it("refuses an edited applied migration and a database from a newer build", () => {
    const directory = join(tempDataDir(), "migrations");
    cpSync(MIGRATIONS_DIR, directory, { recursive: true });
    const db = openDatabase(join(tempDataDir(), "rfstudio.sqlite"));
    try {
      migrate(db, directory);
      const first = join(directory, "0001_foundation.sql");
      writeFileSync(first, `${readFileSync(first, "utf8")}\n-- edited`);
      expect(() => migrate(db, directory)).toThrow(MigrationError);
      expect(() => migrate(db, directory)).toThrow(/has changed since it ran/);
      cpSync(MIGRATIONS_DIR, directory, { recursive: true });
      db.prepare("INSERT INTO schema_migrations VALUES ('9999_future.sql', 'x', 'now')").run();
      expect(() => migrate(db, directory)).toThrow(/does not ship/);
    } finally {
      db.close();
    }
  });

  it("rolls back a failing migration and leaves it pending", () => {
    const directory = join(tempDataDir(), "migrations");
    mkdirSync(directory);
    writeFileSync(join(directory, "0001_ok.sql"), "CREATE TABLE ok (id INTEGER);");
    writeFileSync(
      join(directory, "0002_bad.sql"),
      "CREATE TABLE half (id INTEGER); SELECT nope FROM missing;",
    );
    const db = openDatabase(join(tempDataDir(), "rfstudio.sqlite"));
    try {
      expect(() => migrate(db, directory)).toThrow();
      expect(db.prepare("SELECT name FROM sqlite_master WHERE name='half'").get()).toBeUndefined();
      expect(db.prepare("SELECT name FROM schema_migrations").all()).toEqual([
        { name: "0001_ok.sql" },
      ]);
    } finally {
      db.close();
    }
  });
});

describe("content-addressed files", () => {
  it("writes atomically and leaves no temporary files", () => {
    const directory = tempDataDir();
    const path = join(directory, "nested", "file");
    writeFileAtomicSync(path, "first");
    writeFileAtomicSync(path, "second");
    expect(readFileSync(path, "utf8")).toBe("second");
    expect(readdirSync(join(directory, "nested"))).toEqual(["file"]);
  });

  it("refuses identifiers that could escape the data directory", () => {
    const files = new FileStore(tempDataDir());
    const sha = "a".repeat(64);
    for (const [org, project, digest] of [
      ["..", "p", sha],
      ["org/..", "p", sha],
      ["org", "../p", sha],
      ["org", "p", "../../secrets/auth-secret"],
      ["org", "p", "A".repeat(64)],
    ] as const)
      expect(() => files.blobPath(org, project, digest)).toThrow(/Invalid/);
    expect(files.blobPath("org-1", "project_1", sha)).toContain(
      join("blobs", "org-1", "project_1"),
    );
  });
});

describe("online backup", () => {
  it("copies the database and file trees from a live data directory", async () => {
    const storage = testStorage();
    seed(storage.db, { users: [{ id: "u" }], organizations: [{ id: "org-a" }] });
    const ledger = createProjectLedger(
      createEmptyProject({
        projectId: randomUUID(),
        name: "Backed up",
        createdAt: "2026-10-12T00:00:00.000Z",
        actorId: "u",
      }),
    );
    const { summary } = await storage.ledger.create(
      "org-a",
      { localProjectId: "local", name: "Backed up" },
      ledger,
      { userId: "u", kind: "session" },
    );
    const bytes = new TextEncoder().encode("attachment");
    const sha = createHash("sha256").update(bytes).digest("hex");
    await storage.files.writeBlob("org-a", summary.id, sha, bytes);
    mkdirSync(join(storage.dataDir, "secrets"));
    writeFileSync(join(storage.dataDir, "secrets", "auth-secret"), "secret\n");

    const destination = join(tempDataDir(), "backup");
    expect(await backupDataDir(storage.dataDir, destination)).toEqual([
      "rfstudio.sqlite",
      "blobs",
      "checkpoints",
      "secrets",
    ]);
    const restored = openDatabase(join(destination, "rfstudio.sqlite"));
    try {
      expect(migrate(restored)).toEqual([]);
      const store = new LedgerStore(restored, new FileStore(destination));
      expect(store.head(summary.id).revision).toBe(0);
      expect(store.checkpoint({ id: summary.id, orgId: "org-a" }).revision).toBe(0);
      expect(
        readFileSync(new FileStore(destination).blobPath("org-a", summary.id, sha), "utf8"),
      ).toBe("attachment");
    } finally {
      restored.close();
    }
    await expect(backupDataDir(storage.dataDir, destination)).rejects.toThrow(/not empty/);
  });
});
