# NTIA ITM native and browser integration

The shared `packages/itm-native` crate compiles the official NTIA ITS Irregular Terrain Model (ITM)
point-to-point time/location/situation implementation from source. The CLI and MCP server use it
through `rfstudio-itm-helper`, a single-request JSON process with bounded stdin, timeout, and
stdout/stderr; they ship that helper for their host platform.

The web app runs propagation in the
browser: `packages/itm-wasm` compiles this same vendored source to WebAssembly and runs it in a
dedicated worker. Native/WASM reference-vector comparisons and the real browser smoke are required
qualification gates; [the WASM package](../packages/itm-wasm/README.md) documents the pinned toolchain.

The command accepts terminal heights, a uniformly spaced elevation profile,
radio climate, surface refractivity, frequency, polarization, ground relative
permittivity and conductivity, and structured variability settings. It returns
basic transmission loss, the upstream warning bitmask and decoded warnings, a
decoded model error when applicable, intermediate propagation values, and the
exact upstream commit in a provenance object.

The browser calls ITM through `apps/web/src/studio/domain/itmClient.ts`, which owns the dedicated
WASM worker and exposes capability failures explicitly. The CLI uses the native JSON helper.
Both use the same typed inputs/results and vendored model; neither substitutes a mock loss or
sample terrain profile when a capability or input is unavailable.

## Safety boundary

Rust rejects non-finite values and all inputs outside NTIA's documented ranges
before crossing the native boundary. It additionally requires at least three
terrain elevations, limits a profile to 100,001 elevations, and restricts the
operational path length to greater than 1 km and at most 2,000 km. The C++
adapter independently checks the PFL pointer and shape and exposes fixed-width
types so Windows and Unix `long` widths cannot leak across the ABI. Calculation
runs on a blocking worker, not the UI thread, and native exceptions are caught
inside the C++ adapter rather than crossing the Rust FFI boundary.

## Provenance and verification

- Upstream repository: `https://github.com/NTIA/itm`
- Upstream commit: `183ad95bd813a8be11009df396e1c631356864b2`
- Vendored license and modification log:
  `packages/itm-native/third_party/ntia-itm/`
- Automated tests execute all five rows of the upstream `p2p.csv` against the
  corresponding `pfls.csv` profiles and compare loss to the published values.

NTIA describes those fixtures as a select, non-comprehensive test set. Passing
them proves integration conformance for those inputs; it does not establish
field accuracy or regulatory suitability.

## Current limitations

- Only point-to-point TLS variability is exposed. Confidence/reliability and
  area modes are intentionally not compiled into the product API.
- The selected-link profile UI calls the typed browser worker after acquiring
  and verifying a uniformly sampled elevation profile, and commits each run — exact inputs,
  checksummed terrain references, model identity, outputs, and failures — through the shared
  audited RF-record workflow into versioned project history
  (`apps/web/src/studio/domain/rfAudit.ts`). Datum-aware raster decoding/resampling and reviewed
  climate/default selection remain production gates.
- ITM predicts basic transmission loss. It does not replace the separate link
  budget, antenna-pattern, rain, gaseous absorption, multipath, availability,
  interference, capacity, or regulatory analyses needed for a complete link.
- The 2,000 km product boundary is deliberately stricter than accepting every
  warning-producing path the upstream implementation can evaluate.
- Cross-platform CI must continue compiling and running the native tests on
  Windows, macOS, and Linux; the current local result alone is not that proof.

## Agent CLI and MCP

`rf itm capability` / `get_itm_engine_capability` reports the native helper and exact upstream
model identity. `rf calculate itm` / `calculate_itm_point_to_point` uses the normal write envelope,
`design_id`, `calculation_id`, terrain-package JSON bytes in `content`, and explicit `parameters`.
The parameter names and units match the shared ITM contract, excluding `terrainProfile`:
that profile is derived from the verified package. Both variability exclusion booleans must be
explicit; no environmental or variability values are selected for the agent.

The package must match the design's RF link and ordered endpoints. Values declared in the design
must agree with the calculation parameters. Missing parameters, void terrain, a mismatched design,
or an absent native helper produce durable blocked evidence. Malformed/tampered package bytes are
rejected. Native validation/engine errors produce failed evidence. No FSPL or zero-loss fallback
is substituted. The complete terrain package (including source-response hashes), exact model
parameters, model commit, outputs, and limitations remain in the audited project ledger.

CLI builds ship the helper and NTIA license for their host platform; standalone MCP builds stage
the same helper. CLI release and MCPB archives include it on the existing macOS ARM64, Linux x64,
and Windows x64 release matrix. Other source-built platforms report their actual helper capability.
The transport enforces a 30-second helper timeout and 1 MiB output bound; the helper rejects stdin
over 5 MiB. These limits do not expand the scientific or qualification scope described above.

## Browser WebAssembly build

`packages/itm-wasm` compiles this same Rust crate and C++ bridge to WebAssembly using pinned
Emscripten 4.0.23 and Rust 1.97.0. Its dedicated Web Worker accepts the shared camelCase contract,
preserves all Rust validation and model diagnostics, and reports WebAssembly build provenance.
The browser planner uses this package for RF execution; the CLI and MCP retain the native helper.

All five NTIA fixtures and a deterministic 256-case corpus are compared to the native helper both
in Vitest and in a real browser running production-built Vite artifacts. See
[`packages/itm-wasm/README.md`](../packages/itm-wasm/README.md) for exact tolerances, build and smoke
commands, bundle size, cold-start measurements, recorded evidence, and remaining browser qualification.
