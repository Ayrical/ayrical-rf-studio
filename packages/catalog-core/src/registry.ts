import type { CatalogRecord, CatalogRecordPin } from "./types.js";
import { CATALOG_SCHEMA_VERSION } from "./types.js";

export type CatalogPinResolution =
  | { readonly status: "resolved"; readonly record: CatalogRecord }
  | { readonly status: "missing"; readonly pin: CatalogRecordPin }
  | { readonly status: "ambiguous"; readonly pin: CatalogRecordPin; readonly matches: number }
  | {
      readonly status: "revision-mismatch";
      readonly pin: CatalogRecordPin;
      readonly availableRevisions: readonly number[];
    };

export function pinCatalogRecord(record: CatalogRecord): CatalogRecordPin {
  return {
    schemaVersion: record.schemaVersion,
    recordType: record.recordType,
    recordId: record.id,
    revision: record.revision,
  };
}

/** Resolve an exact revision. This never silently upgrades a project's engineering inputs. */
export function resolveCatalogPin(
  records: readonly CatalogRecord[],
  pin: CatalogRecordPin,
): CatalogPinResolution {
  if (pin.schemaVersion !== CATALOG_SCHEMA_VERSION) return { status: "missing", pin };
  const matchingIdentity = records.filter(
    (record) => record.recordType === pin.recordType && record.id === pin.recordId,
  );
  const exact = matchingIdentity.filter((record) => record.revision === pin.revision);
  if (exact.length > 1) return { status: "ambiguous", pin, matches: exact.length };
  if (exact[0]) return { status: "resolved", record: exact[0] };
  if (matchingIdentity.length === 0) return { status: "missing", pin };
  return {
    status: "revision-mismatch",
    pin,
    availableRevisions: [...new Set(matchingIdentity.map(({ revision }) => revision))].sort(
      (left, right) => left - right,
    ),
  };
}
