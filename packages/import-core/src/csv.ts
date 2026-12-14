import { type DiagnosticCollector, isFormulaLike } from "./diagnostics.js";
import type { ParsedImport, RawImportRecord } from "./raw.js";
import type { ImportLimits } from "./types.js";

interface CsvRecord {
  readonly cells: readonly string[];
  readonly sourceLine: number;
  readonly valid: boolean;
}

export function parseCsv(
  originalText: string,
  limits: ImportLimits,
  diagnostics: DiagnosticCollector,
): ParsedImport & { readonly hasUtf8Bom: boolean } {
  const hasUtf8Bom = originalText.charCodeAt(0) === 0xfeff;
  const text = hasUtf8Bom ? originalText.slice(1) : originalText;
  const parsedRecords: CsvRecord[] = [];
  let cells: string[] = [];
  let field = "";
  let inQuotes = false;
  let justClosedQuote = false;
  let fieldWasQuoted = false;
  let recordStartLine = 1;
  let currentLine = 1;
  let recordValid = true;
  let fatal = false;

  const addField = (): void => {
    if (field.length > limits.maxFieldLength) {
      diagnostics.add({
        severity: "error",
        code: "FIELD_TOO_LONG",
        message: `Field length exceeds the ${limits.maxFieldLength}-character limit.`,
        sourceLine: recordStartLine,
      });
      recordValid = false;
    }
    cells.push(field);
    field = "";
    fieldWasQuoted = false;
    justClosedQuote = false;
  };

  const addRecord = (): boolean => {
    addField();
    const blank = cells.length === 1 && cells[0] === "";
    if (!blank) {
      if (cells.length > limits.maxColumns) {
        diagnostics.add({
          severity: "error",
          code: "TOO_MANY_COLUMNS",
          message: `Record has ${cells.length} columns; the limit is ${limits.maxColumns}.`,
          sourceLine: recordStartLine,
        });
        recordValid = false;
      }
      parsedRecords.push({ cells, sourceLine: recordStartLine, valid: recordValid });
      if (parsedRecords.length - 1 > limits.maxRecords) {
        diagnostics.add({
          severity: "error",
          code: "TOO_MANY_RECORDS",
          message: `CSV exceeds the ${limits.maxRecords}-record limit.`,
          sourceLine: recordStartLine,
        });
        fatal = true;
        return false;
      }
    }
    cells = [];
    recordValid = true;
    recordStartLine = currentLine;
    return true;
  };

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index] as string;
    if (inQuotes) {
      if (character === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
          justClosedQuote = true;
        }
      } else {
        field += character;
        if (character === "\n" || (character === "\r" && text[index + 1] !== "\n")) {
          currentLine += 1;
        }
      }
      continue;
    }

    if (justClosedQuote && character !== "," && character !== "\r" && character !== "\n") {
      diagnostics.add({
        severity: "error",
        code: "CHARACTER_AFTER_QUOTE",
        message: "A closing quote must be followed by a comma or record boundary.",
        sourceLine: recordStartLine,
      });
      recordValid = false;
      fatal = true;
      break;
    }
    if (character === '"') {
      if (field.length !== 0 || fieldWasQuoted) {
        diagnostics.add({
          severity: "error",
          code: "UNEXPECTED_QUOTE",
          message: "A quote may only begin an empty CSV field.",
          sourceLine: recordStartLine,
        });
        recordValid = false;
        fatal = true;
        break;
      }
      inQuotes = true;
      fieldWasQuoted = true;
    } else if (character === ",") {
      addField();
    } else if (character === "\n" || character === "\r") {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      currentLine += 1;
      if (!addRecord()) break;
      recordStartLine = currentLine;
    } else {
      field += character;
    }
  }

  if (inQuotes) {
    diagnostics.add({
      severity: "error",
      code: "UNCLOSED_QUOTE",
      message: "CSV ends inside a quoted field.",
      sourceLine: recordStartLine,
    });
    fatal = true;
  } else if (
    !fatal &&
    (field.length > 0 || cells.length > 0 || fieldWasQuoted || justClosedQuote)
  ) {
    addRecord();
  }

  const header = parsedRecords[0];
  if (header === undefined) {
    diagnostics.add({
      severity: "error",
      code: "MISSING_HEADER",
      message: "CSV must contain a non-empty header record.",
    });
    return {
      detectedFields: [],
      records: [],
      recordCount: 0,
      fatal: true,
      hasUtf8Bom,
    };
  }

  if (!header.valid) fatal = true;

  const headers = header.cells.map((cell) => cell.trim().normalize("NFC"));
  const seenHeaders = new Set<string>();
  headers.forEach((column, index) => {
    if (column.length === 0) {
      diagnostics.add({
        severity: "error",
        code: "EMPTY_COLUMN_NAME",
        message: `Column ${index + 1} has an empty name.`,
        sourceLine: header.sourceLine,
      });
      fatal = true;
    } else if (column.includes("\u0000")) {
      diagnostics.add({
        severity: "error",
        code: "NUL_CHARACTER",
        message: `Column ${index + 1} contains a NUL character.`,
        sourceLine: header.sourceLine,
      });
      fatal = true;
    } else if (seenHeaders.has(column)) {
      diagnostics.add({
        severity: "error",
        code: "DUPLICATE_COLUMN_NAME",
        message: `Column name "${column}" occurs more than once.`,
        sourceLine: header.sourceLine,
        field: column,
      });
      fatal = true;
    }
    seenHeaders.add(column);
  });

  const rawRecords: RawImportRecord[] = parsedRecords.slice(1).map((record, recordIndex) => {
    let valid = record.valid;
    if (record.cells.length !== headers.length) {
      diagnostics.add({
        severity: "error",
        code: "COLUMN_COUNT_MISMATCH",
        message: `Record has ${record.cells.length} fields; the header has ${headers.length}.`,
        recordIndex,
        sourceLine: record.sourceLine,
      });
      valid = false;
    }
    const values = new Map<string, unknown>();
    headers.forEach((headerName, columnIndex) => {
      const value = record.cells[columnIndex];
      if (value !== undefined) {
        values.set(headerName, value);
        if (value.includes("\u0000")) {
          diagnostics.add({
            severity: "error",
            code: "NUL_CHARACTER",
            message: "Cell contains a NUL character, which is not accepted in normalized data.",
            recordIndex,
            sourceLine: record.sourceLine,
            field: headerName,
          });
          valid = false;
        }
        if (isFormulaLike(value)) {
          diagnostics.add({
            severity: "warning",
            code: "FORMULA_INJECTION_RISK",
            message:
              "Cell begins with a spreadsheet formula marker; escape it before spreadsheet export.",
            recordIndex,
            sourceLine: record.sourceLine,
            field: headerName,
          });
        }
      }
    });
    return { index: recordIndex, sourceLine: record.sourceLine, values, valid };
  });

  return {
    detectedFields: headers,
    records: rawRecords,
    recordCount: rawRecords.length,
    fatal,
    hasUtf8Bom,
  };
}
