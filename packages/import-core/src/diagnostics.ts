import type { ImportDiagnostic } from "./types.js";

export class DiagnosticCollector {
  readonly #diagnostics: ImportDiagnostic[] = [];
  readonly #limit: number;
  #truncated = false;
  #errorCount = 0;

  constructor(limit: number) {
    this.#limit = limit;
  }

  add(diagnostic: ImportDiagnostic): void {
    if (diagnostic.severity === "error") this.#errorCount += 1;
    if (this.#diagnostics.length < this.#limit) {
      this.#diagnostics.push(diagnostic);
    } else {
      this.#truncated = true;
    }
  }

  addAll(diagnostics: readonly ImportDiagnostic[]): void {
    for (const diagnostic of diagnostics) this.add(diagnostic);
  }

  get values(): readonly ImportDiagnostic[] {
    return this.#diagnostics;
  }

  get truncated(): boolean {
    return this.#truncated;
  }

  get hasErrors(): boolean {
    return this.#errorCount > 0;
  }

  get errorCount(): number {
    return this.#errorCount;
  }
}

export function isFormulaLike(value: string): boolean {
  const trimmed = value.trim();
  const isPlainNumber = /^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/u.test(trimmed);
  return !isPlainNumber && /^[\t\r ]*[=+\-@]/u.test(value);
}
