import { cpSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import Database from "better-sqlite3";

const FILE_TREES = ["blobs", "checkpoints", "secrets"] as const;

/**
 * Copy a live data directory to `destination` without stopping the server. The database goes
 * first through SQLite's online backup API, then the content-addressed file trees. Files are
 * written before the rows that reference them and never rewritten, so every row in the copied
 * database finds its file in the copied trees.
 */
export async function backupDataDir(dataDir: string, destination: string): Promise<string[]> {
  const target = resolve(destination);
  if (existsSync(target) && readdirSync(target).length > 0)
    throw new Error(`Backup destination ${target} is not empty`);
  mkdirSync(target, { recursive: true, mode: 0o700 });
  const db = new Database(join(dataDir, "rfstudio.sqlite"), {
    readonly: true,
    fileMustExist: true,
  });
  try {
    await db.backup(join(target, "rfstudio.sqlite"));
  } finally {
    db.close();
  }
  const copied = ["rfstudio.sqlite"];
  for (const tree of FILE_TREES) {
    const source = join(dataDir, tree);
    if (!existsSync(source)) continue;
    cpSync(source, join(target, tree), {
      recursive: true,
      preserveTimestamps: true,
      // Skip in-flight temporary files from an upload that has not been renamed into place.
      filter: (path) => !/(^|[/\\])\.tmp-[^/\\]+$/u.test(path),
    });
    copied.push(tree);
  }
  return copied;
}
