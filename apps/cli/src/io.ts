import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, open, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { readAtMost } from "@ayrical-rf/mcp-server/application";
import { CliError } from "./types.js";

export const MAX_CLI_INPUT_BYTES = 10 * 1024 * 1024;

function scanJson(value: unknown, depth = 0): void {
  if (depth > 50) throw new CliError("validation_failed", "JSON input exceeds depth 50", 3);
  if (Array.isArray(value)) {
    for (const item of value) scanJson(item, depth + 1);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  for (const [key, item] of Object.entries(value)) {
    if (key === "__proto__" || key === "prototype" || key === "constructor") {
      throw new CliError("validation_failed", `Unsafe JSON key '${key}' is not allowed`, 3);
    }
    scanJson(item, depth + 1);
  }
}

async function readStdin(): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.byteLength;
    if (bytes > MAX_CLI_INPUT_BYTES) {
      throw new CliError(
        "validation_failed",
        `Standard input exceeds the ${MAX_CLI_INPUT_BYTES} byte limit`,
        3,
      );
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

/**
 * Opens an input path exactly once, refusing to follow a symlink at the final
 * component so the handle names the file the operator named.
 */
async function openInput(absolute: string) {
  const noFollow = constants.O_NOFOLLOW ?? 0;
  try {
    return await open(absolute, constants.O_RDONLY | noFollow);
  } catch (error) {
    // Linux reports ELOOP for a refused symlink; the BSDs report EMLINK.
    if (isErrorCode(error, "ELOOP") || isErrorCode(error, "EMLINK")) {
      throw new CliError(
        "validation_failed",
        `Input '${absolute}' is a symbolic link; pass the file itself`,
        3,
      );
    }
    throw error;
  }
}

/**
 * Reads a file (or standard input) under the shared CLI byte bound without
 * decoding it, so binary import containers such as KMZ and LPP survive intact.
 *
 * The path is resolved once, into a handle, and every later check reads through
 * that handle. A `stat` by path followed by a `readFile` by path resolves twice,
 * which makes the size check advisory — the file can grow in between and be
 * allocated in full — and lets the path name a different file by the second
 * resolution. Input paths reach here from agent- and operator-supplied
 * arguments, so the bound is enforced during the read itself.
 */
export async function readBoundedBinary(path: string): Promise<Buffer> {
  if (path === "-") return readStdin();
  const absolute = resolve(path);
  const handle = await openInput(absolute);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile()) {
      throw new CliError("validation_failed", `Input '${absolute}' is not a regular file`, 3);
    }
    // Advisory only: it rejects an obviously oversized file without reading it, but the file can
    // still grow before or during the read below, which is what actually bounds the allocation.
    if (metadata.size > MAX_CLI_INPUT_BYTES) throw oversizedInput();
    const bytes = await readAtMost(handle, MAX_CLI_INPUT_BYTES);
    if (bytes === undefined) throw oversizedInput();
    return bytes;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

function oversizedInput(): CliError {
  return new CliError(
    "validation_failed",
    `Input exceeds the ${MAX_CLI_INPUT_BYTES} byte limit`,
    3,
  );
}

function isErrorCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

export async function readBoundedText(path: string): Promise<string> {
  return (await readBoundedBinary(path)).toString("utf8");
}

export async function readJsonObject(options: {
  input?: string;
  inputJson?: string;
}): Promise<Record<string, unknown>> {
  if (options.input === undefined && options.inputJson === undefined) return {};
  const content =
    options.inputJson === undefined
      ? await readBoundedText(options.input as string)
      : options.inputJson;
  if (Buffer.byteLength(content, "utf8") > MAX_CLI_INPUT_BYTES) {
    throw new CliError("validation_failed", "JSON input exceeds the 10 MiB limit", 3);
  }
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch (error) {
    throw new CliError(
      "validation_failed",
      `Input is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      3,
    );
  }
  scanJson(value);
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new CliError("validation_failed", "Command input must be a JSON object", 3);
  }
  return value as Record<string, unknown>;
}

export async function confirmDestructive(action: string, confirmed: boolean): Promise<void> {
  if (confirmed) return;
  if (!process.stdin.isTTY || !process.stderr.isTTY) {
    throw new CliError(
      "confirmation_required",
      `Refusing ${action} in noninteractive mode without --yes`,
      7,
    );
  }
  const terminal = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = await terminal.question(`Confirm ${action}? Type 'yes' to continue: `);
    if (answer.trim().toLowerCase() !== "yes") {
      throw new CliError("confirmation_required", "Operation cancelled", 7);
    }
  } finally {
    terminal.close();
  }
}

export async function writeNewArtifact(
  path: string,
  content: string | Uint8Array,
): Promise<string> {
  const absolute = resolve(path);
  const temporary = `${absolute}.${process.pid}.${randomUUID()}.tmp`;
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(temporary, "wx", 0o600);
    await handle.writeFile(content, typeof content === "string" ? "utf8" : undefined);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await link(temporary, absolute);
    if (process.platform !== "win32") {
      const directory = await open(dirname(absolute), "r").catch(() => undefined);
      if (directory) {
        try {
          await directory.sync();
        } finally {
          await directory.close();
        }
      }
    }
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST") {
      throw new CliError(
        "dependency_conflict",
        `Output '${absolute}' already exists; refusing to overwrite it`,
        5,
      );
    }
    throw error;
  } finally {
    await handle?.close().catch(() => undefined);
    await rm(temporary, { force: true }).catch(() => undefined);
  }
  return absolute;
}
