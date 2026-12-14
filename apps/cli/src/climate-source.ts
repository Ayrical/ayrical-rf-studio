import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { readAtMost } from "@ayrical-rf/mcp-server/application";
import { ITU_CLIMATE_MAX_BYTES } from "@ayrical-rf/terrain-core";
import { CliError } from "./types.js";

/** R001.TXT exceeds the ordinary JSON limit; only this explicit source file gets the larger bound. */
export async function readClimateSource(payload: Record<string, unknown>, path: string) {
  if (
    typeof payload.source !== "object" ||
    payload.source === null ||
    Array.isArray(payload.source)
  )
    throw new CliError(
      "validation_failed",
      "input.source must supply the climate file metadata",
      3,
    );
  const source = payload.source as Record<string, unknown>;
  if (source.content !== undefined)
    throw new CliError("usage_error", "Climate content was supplied both in JSON and --source", 2);
  if (path === "-")
    throw new CliError("usage_error", "Climate --source requires an explicit regular file path", 2);
  const resolved = resolve(path);
  const beforeOpen = await lstat(resolved);
  if (beforeOpen.isSymbolicLink() || !beforeOpen.isFile())
    throw new CliError("validation_failed", "Climate source must be a regular nonsymlink file", 3);
  // O_NONBLOCK prevents a raced-in FIFO from blocking before the handle check.
  const handle = await open(
    resolved,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size > ITU_CLIMATE_MAX_BYTES)
      throw new CliError(
        "validation_failed",
        "Climate source must be a regular file no larger than 40 MiB",
        3,
      );
    const bytes = await readAtMost(handle, ITU_CLIMATE_MAX_BYTES);
    if (bytes === undefined)
      throw new CliError("validation_failed", "Climate source exceeds 40 MiB", 3);
    return {
      ...source,
      file_name: source.file_name ?? basename(path),
      encoding: source.encoding ?? "utf8",
      content: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
    };
  } finally {
    await handle.close();
  }
}
