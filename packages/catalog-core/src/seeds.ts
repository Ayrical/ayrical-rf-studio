import type { ManufacturerRecord } from "./types.js";
import { CATALOG_SCHEMA_VERSION } from "./types.js";

export const MANUFACTURER_PLACEHOLDERS: readonly ManufacturerRecord[] = Object.freeze([
  {
    schemaVersion: CATALOG_SCHEMA_VERSION,
    recordType: "manufacturer",
    id: "manufacturer:example-radio",
    lifecycle: "draft",
    revision: 1,
    name: "Example Radio",
    provenance: [
      {
        id: "placeholder:example-radio",
        type: "placeholder",
        title: "Fictional manufacturer for the synthetic equipment catalog",
      },
    ],
  } satisfies ManufacturerRecord,
]);
