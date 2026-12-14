import { randomUUID } from "node:crypto";
import {
  closeSync,
  type Dirent,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { mkdir, open, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";

const SEGMENT = /^[A-Za-z0-9_-]{1,128}$/u;
const TEMPORARY_PREFIX = ".tmp-";
/** Directories are private to the server user; files are written 0600. */
const DIRECTORY_MODE = 0o700;
const SHA256 = /^[a-f0-9]{64}$/u;

function segment(value: string, name: string): string {
  if (!SEGMENT.test(value)) throw new Error(`Invalid ${name} for file storage`);
  return value;
}

function sha(value: string): string {
  if (!SHA256.test(value)) throw new Error("Invalid SHA-256 for file storage");
  return value;
}

/** Durably persist a directory entry (a rename or a new file) on POSIX filesystems. */
function fsyncDirectory(directory: string): void {
  let fd: number | undefined;
  try {
    fd = openSync(directory, "r");
    fsyncSync(fd);
  } catch {
    // Some platforms (Windows) cannot fsync a directory; the file data itself is synced.
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Write to a temp file, fsync, then rename into place: readers see all bytes or none. */
export function writeFileAtomicSync(path: string, bytes: Uint8Array | string): void {
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true, mode: DIRECTORY_MODE });
  const temporary = join(directory, `${TEMPORARY_PREFIX}${randomUUID()}`);
  const fd = openSync(temporary, "wx", 0o600);
  try {
    const buffer = typeof bytes === "string" ? Buffer.from(bytes, "utf8") : bytes;
    let offset = 0;
    while (offset < buffer.byteLength)
      offset += writeSync(fd, buffer, offset, buffer.byteLength - offset);
    fsyncSync(fd);
  } catch (error) {
    closeSync(fd);
    rmSync(temporary, { force: true });
    throw error;
  }
  closeSync(fd);
  try {
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
  fsyncDirectory(directory);
}

export async function writeFileAtomic(path: string, bytes: Uint8Array): Promise<void> {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true, mode: DIRECTORY_MODE });
  const temporary = join(directory, `${TEMPORARY_PREFIX}${randomUUID()}`);
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } catch (error) {
    await handle.close();
    await rm(temporary, { force: true });
    throw error;
  }
  await handle.close();
  try {
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
  fsyncDirectory(directory);
}

/**
 * Content-addressed files under the data directory, scoped by organization and project:
 * attachments and uploads in `blobs/`, full-state ledger checkpoints in `checkpoints/`.
 */
export class FileStore {
  constructor(readonly dataDir: string) {}

  /**
   * Remove temp files a crash left behind mid-write. Call at startup, before serving: no write
   * is in flight then, and a temp file is never referenced by a database row.
   */
  sweepTemporaryFiles(): number {
    let removed = 0;
    const sweep = (directory: string, depth: number) => {
      let entries: Dirent[];
      try {
        entries = readdirSync(directory, { withFileTypes: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw error;
      }
      for (const entry of entries) {
        const path = join(directory, entry.name);
        if (entry.isFile() && entry.name.startsWith(TEMPORARY_PREFIX)) {
          rmSync(path, { force: true });
          removed += 1;
        } else if (entry.isDirectory() && depth > 0) sweep(path, depth - 1);
      }
    };
    // <kind>/<org>/<project>/<file>
    for (const kind of ["blobs", "checkpoints"]) sweep(join(this.dataDir, kind), 2);
    return removed;
  }

  blobPath(orgId: string, projectId: string, sha256: string): string {
    return join(
      this.dataDir,
      "blobs",
      segment(orgId, "organization id"),
      segment(projectId, "project id"),
      sha(sha256),
    );
  }

  checkpointPath(orgId: string, projectId: string, sha256: string): string {
    return join(
      this.dataDir,
      "checkpoints",
      segment(orgId, "organization id"),
      segment(projectId, "project id"),
      `${sha(sha256)}.json`,
    );
  }

  writeCheckpointSync(orgId: string, projectId: string, sha256: string, json: string): void {
    writeFileAtomicSync(this.checkpointPath(orgId, projectId, sha256), json);
  }

  readCheckpointSync(orgId: string, projectId: string, sha256: string): string {
    return readFileSync(this.checkpointPath(orgId, projectId, sha256), "utf8");
  }

  async writeBlob(orgId: string, projectId: string, sha256: string, bytes: Uint8Array) {
    await writeFileAtomic(this.blobPath(orgId, projectId, sha256), bytes);
  }

  async removeBlob(orgId: string, projectId: string, sha256: string): Promise<void> {
    await rm(this.blobPath(orgId, projectId, sha256), { force: true });
  }

  /** Size of a stored blob, or undefined when the file is missing. */
  async blobSize(orgId: string, projectId: string, sha256: string): Promise<number | undefined> {
    try {
      return (await stat(this.blobPath(orgId, projectId, sha256))).size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }
}
