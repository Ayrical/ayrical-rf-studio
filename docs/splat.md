# Run a local SPLAT! path study

Use the [CLI](../apps/cli/README.md#build-and-install) and a separate installation of
[standard SPLAT! 1.4.2](https://manpages.debian.org/unstable/splat/splat.1.en.html) on
Linux or macOS. The adapter runs one point-to-point study, reads its text report
and leaves the project unchanged. It doesn't fetch terrain, bundle SPLAT!, generate
area coverage or automatically switch to another engine.

## Try a synthetic ridge

Run these commands in a fresh directory with `rf-studio`, `splat` and Node.js on your
PATH. Supply `--splat-bin /path/to/splat` on either RF Studio command that uses
`--splat-terrain` if you installed the executable elsewhere.

```sh
rf-studio project create ridge.rfstudio --id ridge --name Ridge --actor-id planner --json
rf-studio site create -p ridge.rfstudio --actor-id planner --yes --reason "Synthetic transmitter" \
  --input-json '{"site":{"id":"a","scenarioId":"baseline","name":"Lookout","location":{"latitude":39.7,"longitude":-105.5},"structureHeightM":30}}' --json
rf-studio site create -p ridge.rfstudio --actor-id planner --yes --reason "Synthetic receiver" \
  --input-json '{"site":{"id":"b","scenarioId":"baseline","name":"Ridge","location":{"latitude":39.752,"longitude":-105.372},"structureHeightM":30}}' --json

mkdir tiles
node -e 'const row="100\n".repeat(500)+"450\n".repeat(30)+"100\n".repeat(670)
require("node:fs").writeFileSync("tiles/39:40:105:106.sdf","106\n39\n105\n40\n"+row.repeat(1200),{flag:"wx"})'

rf-studio rf splat -p ridge.rfstudio --splat-terrain ./tiles \
  --input-json '{"fromSiteId":"a","toSiteId":"b","txHeightM":30,"rxHeightM":30,"frequencyMhz":5800,"model":"itm","scenarioId":"baseline"}' --json
```

The tile describes a 450 m ridge on 100 m terrain. Those elevations are fictional.
The coordinates only position the test path. Compare `data.pathLossDb` with the
standalone executable. Change `model` to `"itwom"` to run the second model.

| Standard SPLAT! 1.4.2 | Flat 100 m terrain | Synthetic ridge |
| --- | ---: | ---: |
| Longley–Rice (`itm`, `-olditm`) | 129.44 dB | 236.07 dB |
| ITWOM 3.0 (`itwom`) | 136.00 dB | 190.27 dB |

These reference values come from the same coordinates and inputs on macOS arm64.
The [adapter tests](../apps/cli/test/splat.test.ts) exercise both profiles with
the installed program when you set `RF_STUDIO_TEST_SPLAT` to its absolute path.

To use the same terrain in the browser, [build the map and CLI together](../README.md#open-a-shared-local-workspace)
with `pnpm workspace:build` before packaging. Start the server from the directory
containing the project. Without a global install, substitute
`node /path/to/ayrical-rf-studio/apps/cli/dist/cli.js` for `rf-studio`.

```sh
rf-studio serve ridge.rfstudio --splat-terrain ./tiles
```

## Use measured terrain

- Select two sites in the same scenario more than 1 km apart. Enter both antenna
  heights **above ground** in metres (0.5–3000 m) and frequency in MHz (20–20000).
  The adapter converts east-positive project coordinates to west-positive QTH
  longitudes and writes heights with an explicit metre suffix.
- Supply uncompressed standard-resolution SDF files for the entire rectangle of
  one-degree tiles containing the endpoints, up to three rows by three columns.
  Each tile must have its original bounds header and 1200 × 1200 integral elevations
  in metres above mean sea level. The adapter rejects missing or incomplete tiles,
  symbolic links, paths outside the sampled grid and sea-level substitutions.
  The HD and compressed formats aren't supported.
- The fixed LRP settings are relative permittivity 15, conductivity 0.005 S/m,
  refractivity 301 N-units, continental temperate climate, vertical polarization,
  50% situations and 50% time. ERP is zero for a loss-only study. Check that the
  assumptions fit your path before using a prediction. This is a propagation
  estimate, separate from received power, fade margin or a service guarantee.

Read `data.report` for the model output and clearance findings. `data.provenance`
records the engine version, project revision, coordinates, inputs, LRP parameters
and SHA-256 of each tile. Keep acquisition and vertical datum metadata with your
original terrain files. The report includes site coordinates. Review it before sharing.

Model code 1 returns a warning. Higher codes, malformed reports, missing executables
and jobs exceeding 30 seconds or the 512 KiB output limit fail the study. RF Studio
removes the temporary job directory after each run.
