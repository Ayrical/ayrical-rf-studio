# Bundled offline basemap — provenance

The planner map's offline reference layer is derived from **Natural Earth**
1:110,000,000 (`110m`) vector data. Natural Earth is released into the
**public domain** — see <https://www.naturalearthdata.com/about/terms-of-use/>.
No attribution is legally required; the map surfaces a "Natural Earth · 110m"
credit anyway as an engineering-honesty courtesy.

## Source

- Repository: `nvkelso/natural-earth-vector` (the canonical GeoJSON mirror)
- Pinned release: **v5.1.2**
- Pinned commit: `f1890d9f152c896d250a77557a5751a93d494776`
- Fetched from: `https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/<layer>.geojson`

## Resolution & honesty note

Every layer is Natural Earth's **1:110m** generalization — the coarsest,
whole-world tier, intended as *geographic context, not survey detail*. The map
labels anything past mid-zoom as having no high-detail data so it never reads as
navigation-grade. **No geometry here was invented**; the generator only coarsens.

## Deterministic transform

`build-basemap.mjs` (colocated) is the sole producer. Given the pinned tag it
emits identical bytes every run. Transforms, all lossless-or-coarsening:

1. Coordinates rounded to **3 decimal places** (≈110 m) — finer than
   the source's own generalization, so no real detail is lost.
2. Consecutive duplicate vertices created by that rounding are removed.
3. Degenerate rings (< 4 positions after rounding) and empty geometries dropped.
4. All feature properties stripped, except populated places keep `name` + `rank`.
5. Populated places filtered to `scalerank <= 4` (capitals +
   major regional cities) and sorted deterministically (rank, name, longitude).

## Layers & integrity

Source SHA-256 is of the raw fetched GeoJSON; regenerate and compare to verify
the upstream bytes have not changed.

| bundle key | source file | source sha256 | source→output features | output vertices |
|---|---|---|---|---|
| `land` | `ne_110m_land.geojson` | `9e0729ee253ca7d7…` | 127 → 127 | 5132 |
| `lakes` | `ne_110m_lakes.geojson` | `eb02ecc86c82004f…` | 24 → 24 | 451 |
| `boundaries` | `ne_110m_admin_0_boundary_lines_land.geojson` | `d42479fd79552cca…` | 331 → 331 | 2995 |
| `subnationalBoundaries` | `ne_110m_admin_1_states_provinces_lines.geojson` | `f204e94d5c4d16c6…` | 109 → 109 | 903 |
| `places` | `ne_110m_populated_places_simple.geojson` | `0dbd25c9ad8bd797…` | 243 → 229 | 229 |

## Output

- File: `natural-earth-110m.json` (227 KiB, minified)
- SHA-256: `e4f425be1d3582618d1f282da1f99d40439fefbcfd4ff42157ca34be596926e5`
- Full source SHA-256 digests:
  - `land`: `9e0729ee253ca7d7a5c4ae9395fb1902264c5377c52e224d13dd85010e2835d9`
  - `lakes`: `eb02ecc86c82004fccbf979058bfabbbd6c2d07968c7844d38eb1c9152d2ffc9`
  - `boundaries`: `d42479fd79552cca4eec7f85fcdca717a790d29ff06be7676f1af0568c6d3f7c`
  - `subnationalBoundaries`: `f204e94d5c4d16c6ce4b59ecb50e264bd95c22b9138d8a994c010c222e186aad`
  - `places`: `0dbd25c9ad8bd797ddf164b067f563be5c16be2c002254eb594862377963f9dc`
