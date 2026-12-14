import type { SourceReference } from "@ayrical-rf/catalog-core";
import type { ImportFieldMapping } from "@ayrical-rf/import-core";
import type { LinkCapacityInput } from "@ayrical-rf/report-core";
import type { ConnectionScope } from "./policy.js";
import type { EquipmentDraftPatch } from "./service.js";
import { mapToolError } from "./tool-errors.js";

export function toolResult(value: object) {
  const structuredContent = JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
  return {
    content: [{ type: "text" as const, text: JSON.stringify(structuredContent, null, 2) }],
    structuredContent,
  };
}

export function toolErrorResult(error: unknown, _scope: ConnectionScope) {
  const structuredContent = mapToolError(error);
  return {
    content: [{ type: "text" as const, text: JSON.stringify(structuredContent, null, 2) }],
    structuredContent,
    isError: true,
  };
}

export function compactMapping(mapping: Record<string, unknown>): ImportFieldMapping {
  return Object.fromEntries(
    Object.entries(mapping).filter(([, value]) => value !== undefined),
  ) as unknown as ImportFieldMapping;
}

export function compactSources(sources: readonly Record<string, unknown>[]): SourceReference[] {
  return sources.map(
    (source) =>
      Object.fromEntries(
        Object.entries(source).filter(([, value]) => value !== undefined),
      ) as unknown as SourceReference,
  );
}

export function compactEquipmentPatch(patch: Record<string, unknown>): EquipmentDraftPatch {
  const compact = Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined),
  );
  if (Array.isArray(compact.sources)) compact.sources = compactSources(compact.sources);
  return compact as EquipmentDraftPatch;
}

export function compactCapacityInputs(
  inputs: readonly Record<string, unknown>[],
): LinkCapacityInput[] {
  return inputs.map(
    (input) =>
      Object.fromEntries(
        Object.entries(input).filter(([, value]) => value !== undefined),
      ) as unknown as LinkCapacityInput,
  );
}
