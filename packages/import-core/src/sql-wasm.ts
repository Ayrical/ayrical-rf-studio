/**
 * Lazily resolves the inlined sql.js wasm payload.
 *
 * The base64 constant is ~880 KiB. A static `export … from "./sql-wasm-base64.js"` made every
 * consumer of the import-core barrel evaluate it at module load, so a one-shot CLI command that
 * never touches a .lpp file still paid the full string allocation on cold start (#269). Keeping the
 * only reference behind this dynamic import lets the bundler defer that module's evaluation until
 * an LPP import/export path first needs it, while the payload still ships inside the single-file
 * bundle (no separate chunk, no network fetch).
 */
export async function loadSqlWasmBase64(): Promise<string> {
  const { SQL_WASM_BASE64 } = await import("./sql-wasm-base64.js");
  return SQL_WASM_BASE64;
}
