#!/usr/bin/env node
/*
 * build-basemap.mjs — deterministic generator for the bundled offline basemap.
 *
 * WHAT: fetches five public-domain Natural Earth 1:110m vector layers from a
 * PINNED release tag, applies a documented deterministic simplification, and
 * writes a single bundled GeoJSON module (`natural-earth-110m.json`) plus a
 * provenance record (`PROVENANCE.md`). The desktop map renders the output as
 * MapLibre GeoJSON sources — fully offline, no runtime network, CSP-clean.
 *
 * HONESTY: this is REAL Natural Earth geography, not invented detail. The only
 * transforms are lossless-or-coarsening: coordinate rounding to a documented
 * precision, removal of consecutive duplicate vertices produced by that
 * rounding, dropping of degenerate rings, and property stripping. Nothing adds
 * geographic detail beyond the source's 1:110,000,000 generalization.
 *
 * REPRODUCIBILITY: pinned tag + pure transform => identical bytes on every run.
 * Re-run with:  node apps/web/src/studio/data/basemap/build-basemap.mjs
 *
 * Natural Earth is in the public domain (naturalearthdata.com/about/terms-of-use).
 */

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SOURCE_TAG = "v5.1.2";
const SOURCE_COMMIT = "f1890d9f152c896d250a77557a5751a93d494776";
const SOURCE_BASE = `https://raw.githubusercontent.com/nvkelso/natural-earth-vector/${SOURCE_TAG}/geojson`;

// Coordinate precision (decimal degrees). 3 dp ≈ 110 m — far finer than the
// source's 1:110m generalization, so rounding loses no real detail while it
// collapses redundant vertices. Places keep 3 dp; area/line geometry too.
const COORD_DP = 3;
// Populated-places rank cutoff. Natural Earth's `scalerank` rises as importance
// falls; <= 4 keeps world capitals + major regional cities (~230 features)
// without turning mid-zoom into label soup.
const PLACE_SCALERANK_MAX = 4;

const layers = [
  { key: "land", file: "ne_110m_land", kind: "area" },
  { key: "lakes", file: "ne_110m_lakes", kind: "area" },
  { key: "boundaries", file: "ne_110m_admin_0_boundary_lines_land", kind: "line" },
  { key: "subnationalBoundaries", file: "ne_110m_admin_1_states_provinces_lines", kind: "line" },
  { key: "places", file: "ne_110m_populated_places_simple", kind: "point" },
];

function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

function roundCoord([longitude, latitude]) {
  const factor = 10 ** COORD_DP;
  // `+ 0` normalises -0 to 0 so the output is byte-stable.
  return [Math.round(longitude * factor) / factor + 0, Math.round(latitude * factor) / factor + 0];
}

/** Round a position list and drop consecutive duplicates the rounding created. */
function simplifyPositions(positions) {
  const output = [];
  for (const position of positions) {
    const rounded = roundCoord(position);
    const previous = output.at(-1);
    if (!previous || previous[0] !== rounded[0] || previous[1] !== rounded[1]) {
      output.push(rounded);
    }
  }
  return output;
}

/** A polygon ring stays valid only if it still has >= 4 positions and closes. */
function simplifyRing(ring) {
  const simplified = simplifyPositions(ring);
  if (simplified.length < 4) return null;
  const first = simplified[0];
  const last = simplified.at(-1);
  if (first[0] !== last[0] || first[1] !== last[1]) simplified.push([first[0], first[1]]);
  return simplified.length >= 4 ? simplified : null;
}

function simplifyPolygon(rings) {
  const simplified = rings.map(simplifyRing).filter(Boolean);
  return simplified.length > 0 ? simplified : null;
}

function simplifyAreaGeometry(geometry) {
  if (geometry.type === "Polygon") {
    const polygon = simplifyPolygon(geometry.coordinates);
    return polygon ? { type: "Polygon", coordinates: polygon } : null;
  }
  if (geometry.type === "MultiPolygon") {
    const polygons = geometry.coordinates.map(simplifyPolygon).filter(Boolean);
    return polygons.length > 0 ? { type: "MultiPolygon", coordinates: polygons } : null;
  }
  return null;
}

function simplifyLineGeometry(geometry) {
  if (geometry.type === "LineString") {
    const line = simplifyPositions(geometry.coordinates);
    return line.length >= 2 ? { type: "LineString", coordinates: line } : null;
  }
  if (geometry.type === "MultiLineString") {
    const lines = geometry.coordinates.map(simplifyPositions).filter((line) => line.length >= 2);
    return lines.length > 0 ? { type: "MultiLineString", coordinates: lines } : null;
  }
  return null;
}

function toFeature(geometry, properties) {
  return { type: "Feature", properties, geometry };
}

function transformArea(source) {
  const features = [];
  for (const feature of source.features) {
    const geometry = simplifyAreaGeometry(feature.geometry);
    if (geometry) features.push(toFeature(geometry, {}));
  }
  return { type: "FeatureCollection", features };
}

function transformLine(source) {
  const features = [];
  for (const feature of source.features) {
    const geometry = simplifyLineGeometry(feature.geometry);
    if (geometry) features.push(toFeature(geometry, {}));
  }
  return { type: "FeatureCollection", features };
}

function transformPoints(source) {
  const features = [];
  for (const feature of source.features) {
    const properties = feature.properties ?? {};
    const scalerank = Number(properties.scalerank ?? properties.SCALERANK ?? 99);
    if (!Number.isFinite(scalerank) || scalerank > PLACE_SCALERANK_MAX) continue;
    if (feature.geometry?.type !== "Point") continue;
    const name = String(properties.name ?? properties.NAME ?? "").trim();
    if (!name) continue;
    features.push(
      toFeature(
        { type: "Point", coordinates: roundCoord(feature.geometry.coordinates) },
        { name, rank: scalerank },
      ),
    );
  }
  // Deterministic order: importance first, then name, then longitude.
  features.sort((left, right) => {
    if (left.properties.rank !== right.properties.rank)
      return left.properties.rank - right.properties.rank;
    if (left.properties.name !== right.properties.name)
      return left.properties.name < right.properties.name ? -1 : 1;
    return left.geometry.coordinates[0] - right.geometry.coordinates[0];
  });
  return { type: "FeatureCollection", features };
}

function countVertices(collection) {
  let total = 0;
  const walk = (value) => {
    if (typeof value[0] === "number") total += 1;
    else for (const entry of value) walk(entry);
  };
  for (const feature of collection.features) {
    if (feature.geometry) walk(feature.geometry.coordinates);
  }
  return total;
}

async function main() {
  const here = dirname(fileURLToPath(import.meta.url));
  const bundle = { version: 1, source: { tag: SOURCE_TAG, commit: SOURCE_COMMIT } };
  const provenanceRows = [];

  for (const layer of layers) {
    const url = `${SOURCE_BASE}/${layer.file}.geojson`;
    process.stdout.write(`Fetching ${layer.file} … `);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Failed to fetch ${url}: HTTP ${response.status}`);
    const rawText = await response.text();
    const source = JSON.parse(rawText);
    const transformed =
      layer.kind === "area"
        ? transformArea(source)
        : layer.kind === "line"
          ? transformLine(source)
          : transformPoints(source);
    bundle[layer.key] = transformed;
    provenanceRows.push({
      key: layer.key,
      file: `${layer.file}.geojson`,
      sourceSha256: sha256(rawText),
      sourceFeatures: source.features.length,
      outputFeatures: transformed.features.length,
      outputVertices: countVertices(transformed),
    });
    process.stdout.write(
      `${source.features.length} → ${transformed.features.length} features, ` +
        `${countVertices(transformed)} vertices\n`,
    );
  }

  // Stable key order; no trailing newline noise. Compact for a small bundle.
  const json = JSON.stringify(bundle);
  const outputPath = join(here, "natural-earth-110m.json");
  writeFileSync(outputPath, `${json}\n`);
  const outputSha = sha256(json);
  const outputKiB = (Buffer.byteLength(json) / 1024).toFixed(0);

  const provenance = `# Bundled offline basemap — provenance

The planner map's offline reference layer is derived from **Natural Earth**
1:110,000,000 (\`110m\`) vector data. Natural Earth is released into the
**public domain** — see <https://www.naturalearthdata.com/about/terms-of-use/>.
No attribution is legally required; the map surfaces a "Natural Earth · 110m"
credit anyway as an engineering-honesty courtesy.

## Source

- Repository: \`nvkelso/natural-earth-vector\` (the canonical GeoJSON mirror)
- Pinned release: **${SOURCE_TAG}**
- Pinned commit: \`${SOURCE_COMMIT}\`
- Fetched from: \`${SOURCE_BASE}/<layer>.geojson\`

## Resolution & honesty note

Every layer is Natural Earth's **1:110m** generalization — the coarsest,
whole-world tier, intended as *geographic context, not survey detail*. The map
labels anything past mid-zoom as having no high-detail data so it never reads as
navigation-grade. **No geometry here was invented**; the generator only coarsens.

## Deterministic transform

\`build-basemap.mjs\` (colocated) is the sole producer. Given the pinned tag it
emits identical bytes every run. Transforms, all lossless-or-coarsening:

1. Coordinates rounded to **${COORD_DP} decimal places** (≈110 m) — finer than
   the source's own generalization, so no real detail is lost.
2. Consecutive duplicate vertices created by that rounding are removed.
3. Degenerate rings (< 4 positions after rounding) and empty geometries dropped.
4. All feature properties stripped, except populated places keep \`name\` + \`rank\`.
5. Populated places filtered to \`scalerank <= ${PLACE_SCALERANK_MAX}\` (capitals +
   major regional cities) and sorted deterministically (rank, name, longitude).

## Layers & integrity

Source SHA-256 is of the raw fetched GeoJSON; regenerate and compare to verify
the upstream bytes have not changed.

| bundle key | source file | source sha256 | source→output features | output vertices |
|---|---|---|---|---|
${provenanceRows
  .map(
    (row) =>
      `| \`${row.key}\` | \`${row.file}\` | \`${row.sourceSha256.slice(0, 16)}…\` | ${row.sourceFeatures} → ${row.outputFeatures} | ${row.outputVertices} |`,
  )
  .join("\n")}

## Output

- File: \`natural-earth-110m.json\` (${outputKiB} KiB, minified)
- SHA-256: \`${outputSha}\`
- Full source SHA-256 digests:
${provenanceRows.map((row) => `  - \`${row.key}\`: \`${row.sourceSha256}\``).join("\n")}
`;

  writeFileSync(join(here, "PROVENANCE.md"), provenance);
  process.stdout.write(`\nWrote natural-earth-110m.json (${outputKiB} KiB), sha256 ${outputSha}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exit(1);
});
