const MAX_MESSAGE_LENGTH = 500;

/** Browser diagnostics stay local and redact project details before logging. */
export function redactDiagnosticText(value: unknown): string {
  const text =
    value instanceof Error ? value.message : typeof value === "string" ? value : String(value);
  return text
    .replace(/https?:\/\/[^\s)\]}]+/giu, "[url]")
    .replace(/[A-Z]:\\(?:[^\\\s]+\\)*[^\\\s]*/giu, "[path]")
    .replace(/\/(?:Users|home|var|tmp|private|Volumes)\/[^\s)\]}]+/giu, "[path]")
    .replace(/[\w.+-]+@[\w.-]+\.[A-Z]{2,}/giu, "[email]")
    .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27}\b/giu, "[id]")
    .replace(/(["'`])(?:(?!\1).){2,}\1/gu, "$1[value]$1")
    .replace(/\b[A-Za-z0-9_=-]{32,}\b/gu, "[token]")
    .replace(/(?<![A-Za-z])[-+]?\d+(?:\.\d+)?(?![A-Za-z])/gu, "[number]")
    .slice(0, MAX_MESSAGE_LENGTH);
}

export function captureAutomaticException(error: unknown, code: string): void {
  console.error(code.replace(/[^A-Za-z0-9_.:-]/gu, "_"), redactDiagnosticText(error));
}
