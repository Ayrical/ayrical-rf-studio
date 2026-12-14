# Ayrical RF Studio agent guide

[Build the CLI](../apps/cli/README.md#build-and-install) to run `rf-studio` commands
or [start a local MCP server](../apps/mcp-server/README.md#library-and-conformance-harness)
with `rf-studio mcp`. Both work on local project files without an account. Cloud commands
require your team's [self-hosted server](self-hosting.md).

## The three rules that prevent most failures

1. **Discover contracts, don't guess flags.** Every CLI command self-describes:
   `rf-studio <command> --help --json` returns `data.contract` with `mutation`,
   `destructive`, `positional_id_field`, `input_fields`, and the full nested
   `input_schema`. When a call fails with `usage_error` or `validation_failed`,
   run that before retrying.
2. **Writes need the envelope.** Every mutation requires `--actor-id` (stable
   identity, not a shared label), `--reason`, and — for `--actor-type agent` —
   `--idempotency-key`. Only *destructive* commands (`destructive: true` in the
   contract: deletes, `scenario archive`, imports, `equipment pattern import`,
   `history undo`) additionally need `--yes` when noninteractive. Reads need
   only `--project`/`-p`. `--read-only` rejects every command published as
   `mutation: true`, before it reads input.
3. **Over MCP, file bytes travel inside JSON, never as paths.** The `source`
   envelope is an object: binary formats (`kmz`, `lpp`) use canonical base64,
   text formats (`csv`, `geojson`, `kml`) use `utf8`. The CLI can build that
   envelope for you — `import inspect|preview|apply` accept `--format <format>
   --source <file>` and choose the encoding from the format — but the MCP tools
   still take the envelope literally.

## Work alongside the local browser map

The planner can run `rf-studio serve plan.rfstudio` from a workspace build. Connect your
CLI or MCP tools to the **same absolute file path**. Never request the private browser URL.
Read the latest revision before proposing changes. Use `--read-only` to review or
`--scenario-mode branch` on an authorized local MCP connection to isolate changes.
The browser follows committed revisions between edits. If you encounter a revision
conflict, reread the project and review the conflicting changes before retrying.

For a point-to-point SPLAT! study on macOS or Linux, inspect
`rf-studio rf splat --help --json`. This CLI command requires a separately installed
SPLAT! executable and `--splat-terrain` with standard SDF tiles. Include the returned
model, version, warnings and terrain checksums with the path loss. The command does
not modify the project. See the [worked example](splat.md).

## Recipe: sign in to Ayrical RF Studio Cloud and verify access

Cloud commands resolve the server in this order: `--server`,
`RF_STUDIO_CLOUD_URL`, then the default saved by `login --set-default` in
`~/.config/rfstudio/cloud.json`. There is no built-in default: with none of
these set, cloud commands exit 2 with `server_not_configured` and make no
request. Ask the user for their server URL rather than guessing one. Accounts
come from the server's administrator. To sign in to a self-hosted server and
keep using it:

```sh
rf-studio login --server https://studio.example.com --set-default --json
```

Afterwards `rf-studio login --json` reuses the saved server; `--server <url>` or
`RF_STUDIO_CLOUD_URL` selects another one.

Login uses the OAuth device flow. In `--json` mode, stdout remains reserved for
the final result while stderr emits one NDJSON progress line that an agent can
parse:

```json
{"type":"device_authorization","verification_uri":"https://…","user_code":"ABCD-EFGH"}
```

Show the `verification_uri` and `user_code` to the user, then wait for login to
finish. Without `--json`, the CLI prints the URL and code on stderr. An
interactive TTY also tries to open the browser, but the printed instructions
remain authoritative.

Before every push, verify the account and its write access:

```sh
rf-studio whoami --json
```

Read `data.user`, `data.organizations[].role`, and `data.token`. Cloud saves
need the `editor` role or higher in the target organization, so treat `whoami`
as the pre-flight check rather than discovering missing access during a push.

## Recipe: list cloud projects and push a portable project

```sh
rf-studio cloud projects --json
rf-studio cloud push /work/my-net.rfstudio --json
```

The first push creates a cloud project and records its binding. Later pushes of
that portable project's local ID update the bound project. If `whoami` reports
more than one organization, select the destination for the first push by ID or
slug:

```sh
rf-studio cloud push /work/my-net.rfstudio --org acme-networking --json
```

## Recipe: pull a cloud project and continue work on another machine

```sh
rf-studio cloud pull <projectId> /work/my-net.rfstudio --json
# Edit /work/my-net.rfstudio with the ordinary local CLI or MCP server.
rf-studio whoami --json
rf-studio cloud push /work/my-net.rfstudio --json
```

`cloud pull` writes a new portable project file and records its binding, so the
next push finds the same cloud project. Bindings live in
`~/.config/rfstudio/cloud-bindings.json` and are scoped by server origin. The same
local project ID can therefore have independent staging and production
bindings.

## Recipe: bind a portable file to an existing cloud project

Use `cloud bind` when adopting an existing cloud project, including after a
first-push collision tells you to bind or pull:

```sh
rf-studio cloud bind /work/my-net.rfstudio <projectId> --json
rf-studio whoami --json
rf-studio cloud push /work/my-net.rfstudio --json
```

Binding verifies that the portable file's local project ID matches the cloud
project before recording the origin-scoped association. Pull instead when the
cloud copy is the state you need locally.

## Recipe: inspect cloud configuration offline and log out

```sh
rf-studio diagnostics --json
rf-studio logout --json
```

`diagnostics` makes no cloud request. Its `data.cloud` section reports the
resolved server, credential file, credential presence, permission safety, and
stored token expiry. `logout` removes credentials for the resolved server
origin.

Every cloud request has a per-request deadline of 30 seconds. Override it on
commands that make requests with `--timeout <seconds>`. Handle cloud failures by
exit status:

| Exit | Meaning | Agent response |
| ---: | --- | --- |
| 2 | Usage | Fix the command or server/organization selection. |
| 3 | Validation | Fix the input or portable project. |
| 4 | Not found | Refresh IDs with `cloud projects`. |
| 5 | Conflict | Pull or bind first; do not retry the same push blindly. |
| 6 | Authorization | Run `login`, then check roles with `whoami`. |
| 9 | Network | Retry with backoff; includes timeouts, rate limits, and invalid responses. |
| 10 | Internal | Report as an unexpected CLI failure rather than classifying it as network trouble. |

## Recipe: set up a project from a data file the user has

The commonest first run: the user has a LINKPlanner `.lpp`, a KML/KMZ, or a CSV
of sites, and no project yet. `project create` takes no source file, so this is
two steps — create the project, then import into it.

For an MCP-only client, bootstrap the same workflow without a CLI handoff:

1. Confirm the absolute destination with the user and register `rf-studio mcp`
   against that not-yet-existing `.rfstudio` path without `--read-only`.
2. Connect. The pending server lists `create_project` and CLI-hosted
   `get_diagnostics` only. Call `create_project` with optional `name` and `id`
   (or `{}` for filename-derived defaults). It never accepts a path or write
   envelope. After success, the same connection publishes its full scoped tool
   surface.
3. Continue with `inspect_import` → `preview_import` → `apply_import`, then
   `validate_project`. Import bytes still travel through the inline `source`
   envelope described below.

Only a genuinely absent destination enters pending state. An existing invalid
file is a startup error, and a pending read-only connection cannot create its
configured file.

1. **Confirm the folder and the file name with the user, then create the
   project.** Never invent a location. End the name in `.rfstudio`: that is the
   portable project extension every Ayrical RF Studio client reads and writes.

   ```sh
   rf-studio project create /work/customer-backhaul.rfstudio \
     --id customer-backhaul --name "Customer Backhaul" \
     --actor-id agent-alice --actor-type agent --json
   ```

2. **`import inspect`** — read-only. Report what the file actually contains
   before proposing anything.

   ```sh
   rf-studio import inspect -p /work/customer-backhaul.rfstudio \
     --format lpp --source "Customer Backhaul.lpp" --json
   ```

3. **`import preview`** with the site mapping, and read what it will *not*
   import. `statistics.candidateRecords` counts only records of the mapped kind,
   so links, unmapped geometry, and duplicates arrive as `diagnostics[]` entries
   — usually `severity: "warning"`, and `rejectedRecords` does not count them.
   Every such diagnostic, and any gap between `candidateRecords` and
   `acceptedRecords`, is a question for the user ("the file also has 7 links —
   import those too?"), not noise to pass over.

   ```sh
   rf-studio import preview -p /work/customer-backhaul.rfstudio \
     --format lpp --source "Customer Backhaul.lpp" \
     --input-json '{"mapping":{"kind":"site","name":"places.attrs.name"}}' --json
   ```

4. **Apply the sites, then apply the links as a second `import apply`.** A link
   resolves its endpoints against sites that already exist, so KML/KMZ/LPP need
   both passes; CSV imports sites only.

   ```sh
   rf-studio import apply -p /work/customer-backhaul.rfstudio \
     --format lpp --source "Customer Backhaul.lpp" \
     --input-json '{"mapping":{"kind":"site","name":"places.attrs.name"}}' \
     --actor-id agent-alice --actor-type agent --idempotency-key backhaul-sites-1 \
     --reason "Import LINKPlanner sites" --yes --json
   rf-studio import apply -p /work/customer-backhaul.rfstudio \
     --format lpp --source "Customer Backhaul.lpp" \
     --input-json '{"mapping":{"kind":"link","name":"links.attrs.name"},"application":{"kind":"link","linkKind":"ptp"}}' \
     --actor-id agent-alice --actor-type agent --idempotency-key backhaul-links-1 \
     --reason "Import LINKPlanner links" --yes --json
   ```

   For KML/KMZ both mappings name `"KML Placemark/name"` instead of
   `"places.attrs.name"`. For a PMP LINKPlanner file, subscriber locations
   import as ordinary sites with a further site apply mapping
   `"subscriber_places.attrs.name"` — the preview's
   `SOURCE_CONTENT_NOT_IMPORTED` diagnostic names it when those rows exist.

5. **`project validate`** the finished file — bounded decode, checksum chain,
   history replay, graph and RF integrity.

   ```sh
   rf-studio project validate -p /work/customer-backhaul.rfstudio --json
   ```

6. **Hand the finished file to the user.** If they review in hosted Studio and
   the CLI is signed in (`rf-studio whoami`), push it so they can open it on the
   map; otherwise give them the file path:

   ```sh
   rf-studio cloud push /work/customer-backhaul.rfstudio --json
   ```

Cross-surface notes:

- The CLI reads the source file for you: `--format <fmt> --source <path>`,
  bounded at 10 MiB.
- MCP never accepts a filesystem path, by policy. Build the `source` envelope
  inline — `utf8` for `csv`/`geojson`/`kml`, canonical `base64` for `kmz`/`lpp`
  — with `content` bounded at 14 MiB and the file it decodes to at 10 MiB.
- MCP `create_project` is available only for the path already fixed in the
  connection configuration. It accepts optional `name`/`id`, never a path. A
  second call or a file appearing concurrently is refused without overwrite.
- Over MCP, `apply_import` requires the `imports`, `topology`, and `history`
  feature groups and a writable (not `--read-only`) connection. Registration is
  gated by `imports`, `history`, and write access; the handler separately checks
  the complete effect-feature set, including `topology`. Check both the tool list
  and its `rfstudio/effect-features` metadata before promising the user a write.

## Recipe: create a project

```sh
rf-studio project create /work/my-net.rfstudio --id my-net --name "My Network" \
  --actor-id agent-alice --actor-type agent --json
```

The new file path is required and is positional; `--project <path>` is an
equivalent explicit form. `--name` defaults to the filename stem and `--id` to
its lowercase hyphenated slug, so use either flag only when the inferred value
is not the intended one. `-o` is for exported artifacts, not the project file.

Genesis creation is the format's deliberate exception to the write envelope: it
records actor and creation time, and exclusive new-file creation supplies retry
safety, so `--reason`, `--idempotency-key`, and `--yes` are accepted but
*ignored* here — the rationale is not stored. Track it externally. `project create` is still a
mutation (`mutation: true`) and is refused under `--read-only`.

Over a writable pending MCP connection, the equivalent call is:

```json
{"name":"My Network","id":"my-net"}
```

Call it as `create_project`. Omit either field for the same filename-derived
default the CLI uses. There is no path or write envelope; the configured path is
immutable connection scope. After success, read revision zero with `get_project`
before the first ordinary enveloped write.

## Recipe: import a LINKPlanner `.lpp` (or KMZ/KML/CSV/GeoJSON)

From the CLI, point `--source` at the file and name the `--format`; the CLI
reads the bytes under its 10 MiB bound and picks base64 for `kmz`/`lpp` and
`utf8` for `csv`/`geojson`/`kml`. Inspect first (read-only), then apply:

```sh
rf-studio import inspect -p /work/my-net.rfstudio \
  --format lpp --source "Example Network.lpp" --json
rf-studio import apply -p /work/my-net.rfstudio \
  --format lpp --source "Example Network.lpp" \
  --input-json '{"mapping":{"kind":"site","name":"places.attrs.name"}}' \
  --actor-id agent-alice --actor-type agent --idempotency-key import-example-1 \
  --reason "Import LINKPlanner sites" --yes --json
```

`--source` fills only the `source` envelope; everything else (`mapping`,
`application` (including row exclusions), `scenario_ref`) still comes from
`--input`/`--input-json`.
Declaring `format` twice with different values is a `usage_error`, not a
silent winner. Over MCP — or when you prefer one self-contained document —
build the whole envelope yourself:

```sh
python3 - <<'EOF'
import base64, json
raw = open("Example Network.lpp", "rb").read()
json.dump({
  "format": "lpp",
  "source": {"encoding": "base64", "content": base64.b64encode(raw).decode(),
             "file_name": "Example Network.lpp"},
  "mapping": {"kind": "site", "name": "places.attrs.name"}
}, open("/tmp/import.json", "w"))
EOF
rf-studio import inspect -p /work/my-net.rfstudio --input /tmp/import.json --json
```

- `inspect` ignores `mapping`; `preview`/`apply` require it. For `lpp` the site
  mapping is exactly `{"kind": "site", "name": "places.attrs.name"}`. For CSV
  it maps your column names (see `rf-studio import preview --help --json`).
- Apply is **create-only and all-or-nothing**: an existing normalized ID or any
  error-diagnosed record blocks the whole transaction. Nothing is overwritten.
- A bad row does not require abandoning the rest of a large import. Use the
  exact zero-based `diagnostics[].recordIndex` returned by `import preview`, add
  it to `application.exclusions`, and apply the same source and mapping again.
  For example:

  ```sh
  rf-studio import preview -p /work/my-net.rfstudio \
    --format csv --source survey.csv \
    --input-json '{"mapping":{"kind":"site","externalKey":"id","name":"name","latitude":"lat","longitude":"lon"}}' --json
  # After reviewing an error diagnostic whose recordIndex is 17:
  rf-studio import apply -p /work/my-net.rfstudio \
    --format csv --source survey.csv \
    --input-json '{"mapping":{"kind":"site","externalKey":"id","name":"name","latitude":"lat","longitude":"lon"},"application":{"kind":"site","exclusions":[{"recordIndex":17}]}}' \
    --actor-id agent-alice --actor-type agent --idempotency-key survey-with-row-17-removed \
    --reason "Import corrected survey rows" --yes --json
  ```

  `apply_import` over MCP takes the identical
  `"application":{"kind":"site","exclusions":[{"recordIndex":17}]}` field.
  Apply re-parses the supplied
  bytes, removes only those identities, and then runs the unchanged atomic
  create-only gate: every error row not named in `application.exclusions` still blocks the
  whole transaction. The transaction reason automatically records each
  excluded physical line (when known) and diagnostic reason code, so the agent
  can fix or deliberately skip the wrong row and move on. To add a corrected
  row later, apply a source containing only that row, or exclude the rows that
  already landed; replaying the whole file unchanged still fails create-only
  collision checks. A normalized row without a diagnostic may be excluded
  using its `normalized_records[].sourceRecordIndex`; its audit code is
  `USER_EXCLUDED_ROW`.
- `.lpp` sites carry stable `lpp:place:<unique_id>` IDs. Import links in a
  second pass: mapping `{"kind": "link", "name": "links.attrs.name"}` (KML/KMZ
  uses `"KML Placemark/name"`) with application
  `{"kind": "link", "linkKind": "ptp"}`. Sites must already exist, because a
  link resolves its endpoints against them.
- An imported link asserts only what the vendor file states. Frequency, channel
  width, antenna heights, and equipment the file cannot resolve are persisted as
  **explicitly unresolved inputs** on the link — never defaulted. `preview` returns
  `link_resolution`, listing per link what will resolve and what will not, before
  you commit. RF calculations over a link with unresolved required inputs are
  blocked with the missing inputs named.
- To bind a vendor antenna GUID to a project equipment record, pass
  `equipmentIds` in the apply application. Nothing is matched by name.

## Recipe: list and edit sites

```sh
rf-studio site list -p /work/my-net.rfstudio --json
rf-studio site update "lpp:place:2f755e23…" -p /work/my-net.rfstudio \
  --input-json '{"patch":{"name":"DIBBLE (edited)"}}' \
  --actor-id agent-alice --actor-type agent --idempotency-key rename-dibble \
  --reason "Rename per customer" --yes --json
rf-studio site create -p /work/my-net.rfstudio \
  --input-json '{"site":{"id":"site:new-tower","scenarioId":"baseline","name":"NEW-TOWER","location":{"latitude":34.72,"longitude":-97.55},"structureHeightM":30}}' \
  --actor-id agent-alice --actor-type agent --idempotency-key add-new-tower \
  --reason "Add candidate site" --yes --json
```

The default scenario id of a freshly created or imported project is `baseline`;
confirm with `rf-studio scenario list … --json` (shape:
`data.scenarios[].scenario.id`).

## Recipe: export back to LINKPlanner or Google Earth

```sh
rf-studio export lpp -p /work/my-net.rfstudio -o /work/my-net.lpp --json   # LINKPlanner Web re-imports this
rf-studio export kml -p /work/my-net.rfstudio -o /work/my-net.kml --json   # Google Earth
rf-studio export lpp -p /work/my-net.rfstudio --scenario experiment \
  -o /work/experiment.lpp --json                                            # one scenario only
```

`export lpp` and `project export --format lpp` are byte-identical aliases.
Output is deterministic (same project state → same bytes) and refuses to
overwrite an existing file — pick a fresh `-o` path or delete first. Vendor RF
fields imported from `.lpp` round-trip verbatim; sites created in Ayrical RF Studio get
deterministic minimal fields plus `lpp-export-minimal-vendor-fields` warnings.

Over MCP, use the same `export_project_package` tool for every format. For
example, “give me a Google Earth file of this network” maps to:

```json
{
  "format": "kml",
  "scenario_ref": "baseline",
  "response_mode": "inline"
}
```

`format` accepts `package`, `lpp`, `geojson`, or `kml`. KML and GeoJSON return
their exact UTF-8 file text in `content`; LPP returns canonical base64 and names
`content_encoding: "base64"`. Omit `scenario_ref` for the complete project, or
use the connection's scenario when it is scoped. Use
`response_mode: "validated-manifest"` when only a compact checksum/size receipt
is needed after the server has parsed and deterministically regenerated the
artifact. The MCP KML/GeoJSON defaults are the CLI defaults: customer-safe and
strictly validated.

## Recipe: audit and undo

```sh
rf-studio history list -p /work/my-net.rfstudio --json      # newest first
rf-studio history undo <transaction-id> -p /work/my-net.rfstudio \
  --actor-id agent-alice --actor-type agent --idempotency-key undo-1 \
  --reason "Undo bad import" --yes --json
```

Undo appends a compensating transaction — history is never rewritten. Every
apply/create/update/delete response includes its committed transaction; keep
the id if you may need to undo. (The MCP tool is `revert_transaction`.)

## Recipe: pick optimal PTP antenna heights

```sh
rf-studio terrain acquire -p /work/my-net.rfstudio -o /work/path.terrain.json \
  --input-json '{"from_site_id":"site:a","to_site_id":"site:b","link_id":"link:ab"}' --json
rf-studio profile sweep -p /work/my-net.rfstudio --source /work/path.terrain.json \
  --input-json '{"frequency_ghz":6,"transmitter_height_options_m_agl":[10,15,20],"receiver_height_options_m_agl":[10,15,20],"maximum_recommended_sample_spacing_m":100,"budget":{"transmit_power_dbm":20,"transmitter_antenna_gain_dbi":30,"receiver_antenna_gain_dbi":30,"receiver_sensitivity_dbm":-75}}' --json
```

Read `data.sweep.value.recommendation`. This is bounded terrain/Fresnel screening; unsupported
diffraction remains `ModelNotCalculated`. Validate the final design in LINKPlanner.

For an already prepared offline GeoTIFF crop, use `terrain extract` to create the same package;
see [the supported CRS/datum scope and recipe](offline-geotiff-profiles.md). This bounded path
requires WGS84 and explicit metre vertical metadata and does not yet read full USGS cache tiles.

### MCP: acquire and analyze the same profile without a CLI handoff

With the default `datasets` and `rf` feature groups enabled:

1. Call `acquire_terrain_profile` with exactly one `from_site_id`/`from` and one
   `to_site_id`/`to`. The tool contacts only USGS EPQS and returns checksummed terrain-package JSON
   in `content`.
2. Pass that `content` to `analyze_terrain_package` with the frequency, endpoint antenna heights,
   and maximum recommended sample spacing. Reuse its `package_handle` for later terrain calls in
   the same session.

`--read-only` permits this flow because it does not modify the project ledger. To disable terrain
and dataset egress/cache access, start `rf-studio mcp` with `--features` that omits `datasets`.

## Recipe: discover, review, and download a TNM elevation dataset over MCP

1. Call `list_datasets` and require `download_status: "available"`. A source checkout without the
   packaged helper reports `native-helper-missing`; do not retry it as a spawn failure.
2. Call `discover_datasets` with WGS84 bounds, `dataset` (`1-arc-second` or
   `1/3-arc-second`), and optionally `maximumResults`. Review title, update time, footprint, size,
   and warnings for the returned products.
3. Call `download_dataset` with only the chosen product's `sourceId` (plus optional `quota_bytes`
   or `expected_sha256`). The server resolves the reviewed product internally; URL-like fields are
   rejected. Use `dataset_status` with the same `sourceId`, and use `dataset_inventory` for an
   offline view of every complete, partial, or abandoned cache entry.
4. Dataset GeoTIFF bytes are opaque cache material, not terrain-profile package JSON. For link
   clearance analysis, call `acquire_terrain_profile`, then pass its `content` to
   `analyze_terrain_package` as described above.

Reviewed `sourceId` values are session-local. After reconnecting, discover again before status,
download, or discard. `discard_dataset` affects only the managed cache and remains available under
`--read-only`; omitting the `datasets` feature removes the whole family. If `dataset_inventory`
shows an entry whose product has fallen out of TNM discovery, MCP cannot review its `sourceId` and
therefore cannot discard it; use CLI `dataset discard` with the exact reviewed product instead.

## Recipe: screen AP sites for subscriber coverage

```sh
rf-studio rf coverage -p /work/my-net.rfstudio --input coverage.json --json
```

`coverage.json` supplies `frequency_mhz`, `threshold_dbm`, candidates, subscribers, transmit power,
and antenna gains. Read `data.coverage.value.selection` and `perCandidate`. This is spherical ideal
free-space screening only: terrain, clutter, interference, availability, antenna heights, and vendor
performance are not evaluated. Validate selected designs in LINKPlanner.

## MCP equivalents

The MCP server advertises the same operations as tools (`create_project`, `inspect_import`,
`preview_import`, `apply_import`, `list_sites`, `update_site`,
`export_project_package` with `format: "package" | "lpp" | "geojson" | "kml"`,
`validate_project`, CLI-hosted `get_diagnostics`, `revert_transaction`, …) with
zod-validated input/output schemas and a workflow summary in the connection's
`instructions`. Differences from the CLI:

### Branch-first MCP workflow

For a writable agent that should read the whole project but isolate its changes, start the server
in branch mode:

```sh
rf-studio mcp --project /work/my-net.rfstudio --actor-id agent-alice --scenario-mode branch
```

1. Read `get_project`, then call `create_scenario` for empty work or `clone_scenario` to materialize
   an existing scenario as a new branch. The new scenario's durable `provenance.actorId` records
   `agent-alice` as its creator.
2. Pass that scenario on every scenario-taking write (`scenario_ref` for imports and snake-case MCP
   inputs; `scenarioId` inside topology/RF records). Branch mode reads every scenario but writes only
   to non-baseline scenarios created by the same `--actor-id`, including after reconnecting.
3. When the work is ready, tell the user which scenario to review — with `rf-studio scenario compare`,
   or on the **Compare changes** tab in hosted Studio. Do not merge or copy it into baseline on the
   user's behalf.
   For an explicitly authorized human-reviewed handoff, see [review and apply an alternative](scenario-merge.md).

`--scenario-mode branch` and strict `--scenario-ref <id>` are mutually exclusive. To edit main
deliberately, reconnect without branch mode and pass `scenario_ref: "baseline"` (or
`scenarioId: "baseline"`) explicitly. On an unscoped writer, omitting the scenario is accepted only
while baseline is the project's sole scenario; the response then warns: “Wrote to baseline (main).
Create a scenario for changes you want reviewed separately.” Once another scenario exists, omission
returns `scenario_required` with both fixes: create/clone a scenario, or explicitly name baseline.
This sole-baseline carve-out keeps fresh-project and two-pass sites-then-links imports working while
making the destination visible in every write response.

- The project file is fixed at connection time (`--project` in the server
  command); tools never take paths. Actor identity likewise comes from
  `--actor-id` at startup.
- Every advertised MCP transaction write requires `expected_revision`,
  `idempotency_key`, and `reason`; revision-zero `create_project` is the genesis
  exception described above. Immediately before a transaction write, read the current project revision
  from an available project-backed read: use `get_project` when the `projects`
  feature is enabled; for `apply_import`, the required `topology` feature also
  makes `list_sites` available, and its response includes `revision`. Pass that
  value as `expected_revision`; omission fails tool-schema validation before the
  handler runs.
- Every MCP transaction write also requires `history` plus all features in its
  `rfstudio/effect-features` metadata. Of the writes named here, `apply_import`
  requires `imports`, `topology`, and `history`; `update_site` requires
  `topology`, `rf`, and `history`. `revert_transaction` requires `history` and
  rechecks every feature affected by the transaction being reversed. Use the
  exact `reversal.arguments` returned by a successful write: it already contains
  the transaction ID and the new current revision.
- `tools/list` includes only tools available to the connection. Calling a known
  but gated tool returns `isError: true` with `code: "tool_unavailable"`, every
  applicable machine-readable `reasons` entry, and the exact reconnect/startup
  fix; relay that fix instead of retrying. For example:

  ```json
  {
    "code": "tool_unavailable",
    "message": "Start rf-studio mcp with --features imports,topology,history to enable apply_import.",
    "retryable": false,
    "reasons": [
      { "kind": "missing_feature_groups", "missing": ["topology", "history"] }
    ]
  }
  ```

  A name outside the server's tool inventory remains protocol error `-32602`;
  treat that as a typo or client/server version mismatch, not a reconnect hint.
- Read-only analysis agents should connect with `--read-only`; strict scenario-scoped agents with
  `--scenario-ref <id>`; branch writers with `--scenario-mode branch`. Read-only composes with
  branch mode as read-everything with all project-ledger writes unavailable. Read-only gates
  project-ledger writes, not managed dataset-cache effects.
- With `datasets` enabled, MCP fetches terrain only from fixed USGS EPQS and discovers TNM products
  only from fixed TNMAccess; cache transfer targets are resolved internally from a reviewed
  `sourceId`. Omit `datasets` from `--features` for a no-egress/cache server.

## Attach regulatory and inspection documents

Attachment bytes use the same inline source rule as imports: callers send base64, never a local
path. The ledger stores metadata only. Local bytes live immutably at
`<project>.attachments/<sha256>`; removing metadata intentionally retains that blob until a future
garbage-collection workflow.

```bash
rf-studio attachment add -p /work/my-net.rfstudio \
  --actor-id agent:planner --reason "Attach current FCC ASR registration" \
  --idempotency-key attach-asr-123 --input /work/add-asr.json --yes

# /work/add-asr.json:
{
    "attachment": {
      "id": "attachment:asr-123", "scenarioId": "baseline",
      "target": {"entityType": "site", "entityId": "site:tower-a"},
      "kind": "fcc-asr", "filename": "asr-123.pdf", "mediaType": "application/pdf",
      "tags": ["fcc"], "source": {"encoding": "base64", "content": "JVBERi0x..."}
    }
}

rf-studio attachment list -p /work/my-net.rfstudio \
  --input /work/site-attachments-filter.json --json
rf-studio attachment get -p /work/my-net.rfstudio attachment:asr-123 --json
rf-studio attachment remove -p /work/my-net.rfstudio attachment:asr-123 \
  --actor-id agent:planner --reason "Superseded document" \
  --idempotency-key remove-asr-123 --yes
```

For MCP, enable `attachments,history`. Use `add_attachment`, `list_attachments`, and
`get_attachment`. Attachment content is bounded to 10 MiB after base64 decoding.

## Known stumble points

| Symptom | Cause | Fix |
| --- | --- | --- |
| `<path> or --project is required` on `project create` | Destination missing | `project create /work/my-net.rfstudio --actor-id <id>` |
| `validation_failed … path: ["mapping"]` on preview/apply | `mapping` missing from input JSON | add `{"kind":"site","name":"places.attrs.name"}` (lpp) |
| `Unknown option '--source-file'` | No such flag | the flag is `--source <file>`, paired with `--format` |
| `Output '…' already exists` on export | Overwrite refusal is deliberate | export to a fresh path |
| A destructive command refuses to run noninteractively | Confirmation missing | pass `--yes` for that destructive scripted call |
| `scenario_required` on a write | The target was omitted after alternatives exist, or branch mode does not own it | create/clone and name an owned scenario; reconnect unscoped only for a deliberate baseline edit |
| Exit 2 with `server_not_configured` on a cloud command | No `--server`, `RF_STUDIO_CLOUD_URL`, or saved default | ask the user for the server URL, then `rf-studio login --server <url> --set-default` |
| Exit 6 with `Run 'rf-studio login' first` | No credentials exist for the resolved server origin | run `rf-studio login`, then verify access with `rf-studio whoami` |
| Exit 5: a cloud project with this local project ID already exists | The first push hit the cloud uniqueness constraint without a local binding | use `rf-studio cloud bind <file> <projectId>` to adopt it, or pull it first |

## Native ITM calculations

After creating a durable RF design, inspect `rf-studio rf calculate itm --help --json`.
Use `rf-studio rf itm capability --project PROJECT --json` (MCP: `get_itm_engine_capability`)
to inspect the installed native engine. `rf calculate itm` (MCP: `calculate_itm_point_to_point`)
requires the normal audited write envelope, `design_id`, `calculation_id`, checksummed terrain
package JSON bytes in `content`, and explicit camelCase model inputs in `parameters`. The terrain
package must match the design's RF link and endpoint A/B order. No paths or URLs are fetched.

Parameters are `txHeightMeters`, `rxHeightMeters`, `frequencyMhz`, `radioClimate`,
`refractivityNUnits`, `polarization`, `relativePermittivity`, `conductivitySPerMeter`, and
`variability` (`mode`, `excludeLocationVariability`, `excludeSituationVariability`, `timePercent`,
`locationPercent`, `situationPercent`). Read the machine contract for supported enums/ranges.
Missing inputs and unavailable engines create blocked evidence. Never invent environmental
values to unblock a run. A complete ITM result is basic transmission loss, not a complete link
budget, availability commitment, sector-capacity prediction, or regulatory approval.
## Sourced climate grids

Use `rf-studio climate lookup -p project.rfstudio.json --source /path/LogK.csv
--input-json '{"dataset":"p530-19-logk","latitude":40.1875,"longitude":-104.375,"source":{"retrieved_at":"2026-09-04T00:00:00.000Z"}}' --json`
(on one shell line). The offline MCP equivalent is `lookup_climate_grid` with the
original UTF-8 file bytes in `source.content`; no local paths cross MCP. Supported
files are P.837-8 `R001.TXT`, P.530-19 `LogK.csv`/`dN75.csv`, and P.453-14 annual
`DN_50d00_v1.txt`. Obtain the original files under ITU terms; no maps are bundled.
Check `source_verification`, warnings, coordinates and corner weights before use.
Copy returned `model_inputs` and **all** `input_provenance` to rain/multipath
requests. P.453 signed gradient is not ITM refractivity or P.530 dN75 and has no
calculator mapping. Use path-centre coordinates for P.530. The dedicated climate
`--source` limit is 40 MiB; other JSON input limits are unchanged.
See [climate-grid-adapters.md](climate-grid-adapters.md) for source links, exact
filenames/checksums, file verification, scope and remaining gas/clutter work.

## PTP assessment and human handoff

Use `rf-studio report assessment --help --json` (MCP: `generate_ptp_assessment`) to collect
current recorded evidence, scoped assigned equipment and sourced BOM, missing inputs, and
prioritized review steps without changing the project or running calculations. Supply
`generated_at`; optionally select `link_id`, choose `security_profile: "internal"` for exact
ledger identities/provenance, and request `include_markdown: true` for the same report in a
human-readable form. CLI `--output review.md` writes that Markdown when requested; JSON remains
available through `--json`. Customer output is the default and follows the report redaction policy.

The report withholds numeric results from stale, failed, blocked, superseded, or contradictory
records and selects the latest ledger attempt per model. A new failure never reveals an older
success. It does not invent equipment performance, SKUs, prices, availability, or capacity.
Review unresolved procurement and external engineering/field requirements before treating the
assessment as a construction or service-activation handoff.

## Propagation outage

`rf calculate propagation` / MCP `calculate_propagation_outage` persists a sourced P.530-19/P.841-5 single-hop BER outage chain: shallow/deep and selective fading, rain, explicit XPD/diversity and annual conversion. Inspect `--help --json`; provide measured modem signatures, one BER threshold, climate provenance and reviewed static-budget/applicability facts. Missing terms block, rain outside the supported time range retains probability bounds, and service availability remains unset. See [the supported chain, primary equations and recipe](propagation-outage.md).

## PMP sector evaluation

Use `rf-studio rf pmp evaluate --help --json` (MCP: `evaluate_pmp_sector`) for the explicit-input
PMP downlink model. Supply sourced sector/subscriber, path-loss, interference and capacity
snapshots with a new immutable `evaluation_id`, the target `scenario_ref` and the normal audited
write envelope. Never substitute invented antenna patterns, modem rate thresholds or noise
measurements. Read back with `rf pmp get` / `get_pmp_evaluation`; `rf pmp list` /
`list_pmp_evaluations` reports effective freshness alongside the recorded aggregate. Stale
results are historical evidence, not current capacity. Invalid calculations are rejected before
persistence, so a saved evaluation is not proof that a later attempted calculation succeeded.

These records use portable format 7. Scenario cloning preserves and rebinds them, while merges
involving PMP evidence currently refuse unsupported changes. The model estimates downlink
application goodput under explicit assumptions; it does not establish uplink behavior, vendor
scheduler equivalence or service availability. See [the sourced input recipe and model limits](pmp-evaluation.md).
