import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

export type Db = Database.Database;

/** Shipped next to dist/ in the image and next to src/ in the workspace. */
export const MIGRATIONS_DIR = fileURLToPath(new URL("../migrations/", import.meta.url));
const MIGRATION_NAME = /^\d{4}_[a-z0-9_]+\.sql$/u;

/**
 * Open the one database file. WAL lets readers proceed during a commit; `synchronous=FULL`
 * makes every acknowledged ledger commit durable across power loss, not just process crashes.
 */
export function openDatabase(file: string): Db {
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = FULL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  return db;
}

export class MigrationError extends Error {
  override name = "MigrationError";
}

/**
 * Apply pending migrations in name order, each in its own transaction, idempotently. A changed or
 * missing applied migration stops startup: the database was written by a different server build.
 */
export function migrate(db: Db, directory = MIGRATIONS_DIR): string[] {
  db.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY NOT NULL, sha256 TEXT NOT NULL, applied_at TEXT NOT NULL)",
  );
  const files = readdirSync(directory)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  for (const name of files)
    if (!MIGRATION_NAME.test(name)) throw new MigrationError(`Unexpected migration file ${name}`);
  const applied = new Map(
    db
      .prepare<[], { name: string; sha256: string }>("SELECT name, sha256 FROM schema_migrations")
      .all()
      .map((row) => [row.name, row.sha256]),
  );
  for (const name of applied.keys())
    if (!files.includes(name))
      throw new MigrationError(
        `The database has migration ${name}, which this server does not ship. Run the server version that created the database, or restore a backup.`,
      );
  const record = db.prepare(
    "INSERT INTO schema_migrations (name, sha256, applied_at) VALUES (?, ?, ?)",
  );
  const ran: string[] = [];
  for (const name of files) {
    const sql = readFileSync(join(directory, name), "utf8");
    const digest = createHash("sha256").update(sql).digest("hex");
    const previous = applied.get(name);
    if (previous !== undefined) {
      if (previous !== digest)
        throw new MigrationError(`Applied migration ${name} has changed since it ran`);
      continue;
    }
    db.transaction(() => {
      db.exec(sql);
      record.run(name, digest, new Date().toISOString());
    })();
    ran.push(name);
  }
  return ran;
}
