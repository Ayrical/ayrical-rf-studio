import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

export function attachmentDirectory(projectPath: string): string {
  return `${projectPath}.attachments`;
}

export function attachmentSha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export class LocalAttachmentStore {
  constructor(readonly projectPath: string) {}

  path(sha256: string): string {
    return join(attachmentDirectory(this.projectPath), sha256);
  }

  async put(bytes: Uint8Array, expectedSha256?: string): Promise<string> {
    if (bytes.byteLength > MAX_ATTACHMENT_BYTES)
      throw new RangeError(`Attachment exceeds the ${MAX_ATTACHMENT_BYTES} byte limit`);
    const sha256 = attachmentSha256(bytes);
    if (expectedSha256 !== undefined && expectedSha256 !== sha256)
      throw new Error(`Attachment digest mismatch: expected ${expectedSha256}, received ${sha256}`);
    const directory = attachmentDirectory(this.projectPath);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const destination = this.path(sha256);
    const existing = await this.readIfPresent(sha256);
    if (existing !== undefined) {
      if (attachmentSha256(existing) !== sha256)
        throw new Error(`Attachment blob '${sha256}' is corrupt`);
      return sha256;
    }
    const temporary = join(directory, `.${sha256}.${process.pid}.${randomUUID()}.tmp`);
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(
        temporary,
        constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
        0o600,
      );
      await handle.writeFile(bytes);
      await handle.sync();
      await handle.close();
      handle = undefined;
      await rename(temporary, destination);
      if (process.platform !== "win32") {
        const directoryHandle = await open(dirname(destination), "r").catch(() => undefined);
        try {
          await directoryHandle?.sync();
        } finally {
          await directoryHandle?.close();
        }
      }
    } finally {
      await handle?.close().catch(() => undefined);
      await rm(temporary, { force: true }).catch(() => undefined);
    }
    const stored = await this.read(sha256);
    if (attachmentSha256(stored) !== sha256)
      throw new Error(`Attachment blob '${sha256}' failed verification`);
    return sha256;
  }

  async read(sha256: string): Promise<Buffer> {
    const handle = await open(this.path(sha256), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) throw new Error(`Attachment blob '${sha256}' is not a regular file`);
      if (stat.size > MAX_ATTACHMENT_BYTES)
        throw new RangeError(`Attachment exceeds the ${MAX_ATTACHMENT_BYTES} byte limit`);
      const bytes = await handle.readFile();
      if (attachmentSha256(bytes) !== sha256)
        throw new Error(`Attachment blob '${sha256}' is corrupt`);
      return bytes;
    } finally {
      await handle.close();
    }
  }

  private async readIfPresent(sha256: string): Promise<Buffer | undefined> {
    try {
      return await this.read(sha256);
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT")
        return undefined;
      throw error;
    }
  }
}
