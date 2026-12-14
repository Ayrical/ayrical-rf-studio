import type { FileHandle } from "node:fs/promises";
import { McpServiceError } from "./service-errors.js";

const CHUNK_BYTES = 64 * 1024;

/** The subset of `FileHandle` a bounded read needs, so tests can drive the growth case directly. */
export type BoundedReadHandle = Pick<FileHandle, "read">;

/**
 * Read at most `maximumBytes + 1` bytes from an already-opened handle.
 *
 * A `stat` reports the size at one instant. The file can grow between that stat and the read, or
 * during the read itself, so a size check alone never bounds the allocation — that is the whole
 * reason this exists instead of `readFile()`. Reading exactly one byte past the limit is what
 * makes "too large" decidable without ever materialising the oversized file; that byte is
 * discarded along with the rest.
 *
 * Returns `undefined` when the limit is exceeded so callers that treat an oversized file as
 * "not mine" can say so without an exception. Use {@link readBounded} when oversize is an error.
 */
export async function readAtMost(
  handle: BoundedReadHandle,
  maximumBytes: number,
): Promise<Buffer | undefined> {
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 1) {
    throw new McpServiceError(
      "validation_failed",
      "A bounded read limit must be a positive safe integer",
    );
  }
  const chunks: Buffer[] = [];
  let total = 0;
  while (total <= maximumBytes) {
    const buffer = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, maximumBytes + 1 - total));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
    if (bytesRead === 0) break;
    chunks.push(buffer.subarray(0, bytesRead));
    total += bytesRead;
  }
  if (total > maximumBytes) return undefined;
  return chunks.length === 1 ? (chunks[0] ?? Buffer.alloc(0)) : Buffer.concat(chunks, total);
}

/** {@link readAtMost} for callers that must reject an oversized file rather than ignore it. */
export async function readBounded(
  handle: BoundedReadHandle,
  maximumBytes: number,
  subject: string,
): Promise<Buffer> {
  const bytes = await readAtMost(handle, maximumBytes);
  if (bytes === undefined) {
    throw new McpServiceError(
      "validation_failed",
      `${subject} exceeds the ${maximumBytes} byte limit`,
    );
  }
  return bytes;
}
