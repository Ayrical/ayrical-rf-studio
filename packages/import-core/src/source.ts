import { sha256Hex } from "./sha256.js";
import type { ImportDiagnostic, ImportLimits, ImportSource, SourceFingerprint } from "./types.js";

export const MAX_IMPORT_SOURCE_BYTES = 10 * 1024 * 1024;

export interface DecodedSource {
  readonly fingerprint: SourceFingerprint;
  readonly text: string | null;
  readonly diagnostics: readonly ImportDiagnostic[];
}

export function decodeSource(source: ImportSource, limits: ImportLimits): DecodedSource {
  const fingerprint = { sha256: sha256Hex(source.bytes), byteLength: source.bytes.byteLength };
  if (source.bytes.byteLength > limits.maxBytes) {
    return {
      fingerprint,
      text: null,
      diagnostics: [
        {
          severity: "error",
          code: "SOURCE_TOO_LARGE",
          message: `Source is ${source.bytes.byteLength} bytes; the limit is ${limits.maxBytes} bytes.`,
        },
      ],
    };
  }
  try {
    return {
      fingerprint,
      text: new TextDecoder("utf-8", { fatal: true }).decode(source.bytes),
      diagnostics: [],
    };
  } catch {
    return {
      fingerprint,
      text: null,
      diagnostics: [
        {
          severity: "error",
          code: "INVALID_UTF8",
          message: "Source is not valid UTF-8.",
        },
      ],
    };
  }
}

export function utf8Source(text: string, fileName?: string): ImportSource {
  const bytes = new TextEncoder().encode(text);
  return fileName === undefined ? { bytes } : { bytes, fileName };
}
