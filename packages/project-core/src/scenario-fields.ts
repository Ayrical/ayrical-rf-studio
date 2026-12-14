import type { JsonValue } from "./domain.js";
import { canonicalStringify } from "./serialization.js";

export interface ScenarioFieldChange {
  path: string;
  before: JsonValue | null;
  after: JsonValue | null;
}

/** Keep original values for review; normalize only proven references when deciding equality. */
export function scenarioFieldChanges(
  before: Record<string, JsonValue> | undefined,
  after: Record<string, JsonValue> | undefined,
  normalize: (path: string, value: JsonValue | undefined) => JsonValue | undefined = (_, value) =>
    value,
  prefix = "",
): ScenarioFieldChange[] {
  return [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])]
    .sort()
    .flatMap((key) => {
      const a = before?.[key];
      const b = after?.[key];
      const path = prefix ? `${prefix}.${key}` : key;
      if (
        a &&
        b &&
        typeof a === "object" &&
        typeof b === "object" &&
        !Array.isArray(a) &&
        !Array.isArray(b)
      )
        return scenarioFieldChanges(a, b, normalize, path);
      if (
        canonicalStringify(normalize(path, a) ?? null) ===
        canonicalStringify(normalize(path, b) ?? null)
      )
        return [];
      return [{ path, before: a ?? null, after: b ?? null }];
    });
}
