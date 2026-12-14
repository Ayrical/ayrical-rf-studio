# `@ayrical-rf/export-core`

Pure, deterministic handoff exports for Ayrical RF Studio projects. The package performs no network or
filesystem access, so the web client, CLI, and MCP server can put their own authorization and file-save
boundaries around the same export logic.

## Formats

- KML 2.2 (`.kml`) for Google Earth. A KML file is directly openable in Google Earth; KMZ is only a
  ZIP container and is intentionally not produced here.
- GeoJSON FeatureCollection (`.geojson`) for GIS tools.
- Native LINKPlanner 3.1 (`.lpp`) as deterministic bzip2-compressed SQLite. This asynchronous writer
  returns binary `Uint8Array` content and never reads files or resolves vendor catalog values.

Both formats include valid sites and RF link geometry. Project graph validation is strict by default,
so invalid input fails before an artifact is produced. A recovery workflow may explicitly request
`validationMode: "best-effort"`; broken endpoints and invalid coordinates then produce warnings and
are omitted. The UI must never silently fall back to that mode. Output ordering and number formatting
are deterministic.

## Security profiles

`customer` is the default. It includes display names, coordinates, structure facts, RF frequency,
channel width, endpoint display names, antenna heights, link state, distance, polarization, and target
availability. Customer feature IDs are export-local ordinals.

It does **not** include internal project/site/link IDs, IP addresses or prefixes, device/interface or
equipment identifiers, address, notes, tags, serial/MAC/asset data, firmware, or provenance actor/source
fields. The exporter never traverses the project device, interface, IP, or equipment collections for a
customer export.

`internal` is an explicit opt-in and adds internal IDs, endpoint device/interface/antenna references,
address, notes, tags, transmit power, and provenance fields. Treat the resulting file as sensitive.

```ts
import { exportProjectKml, exportProjectGeoJson } from "@ayrical-rf/export-core";

const safeForCustomer = exportProjectKml(projectState); // customer profile
const engineeringHandoff = exportProjectGeoJson(projectState, {
  securityProfile: "internal",
});
```

## Safety and bounds

- XML text and attribute values are escaped; forbidden XML 1.0 control characters are replaced.
- KML contains no HTML descriptions, scripts, remote styles, links, overlays, or evaluated content.
- Default limits: 10,000 sites, 20,000 links, 8,000 characters per sensitive text field, and 50 MiB
  output. Hard ceilings prevent callers from disabling resource bounds.
- A size or entity-count breach throws `ExportLimitError`; no partial artifact is returned.
- Warnings contain internal entity IDs only for the `internal` profile.

CSV is intentionally left to the report layer: duplicating a flat register here would create another
redaction surface without improving Google Earth or GIS interoperability.
