# Ayrical RF Studio CLI

[Build and install the CLI](#build-and-install) to work with portable project files from the
shell. Each command names its project file. You can plan links, import sites, run RF calculations,
and export reports locally without an account.

Run `rf-studio guide` for the [agent guide](../../docs/agent-guide.md) or
`rf-studio <command> --help --json` for the command's input contract. The MCP server
also exposes the guide at `rfstudio://guide/agent`.

## Shared local workspace

Build the [workspace](../../README.md#open-a-shared-local-workspace) before packaging to
include the browser planner. The CLI-only build supports `rf splat` without the map.

```sh
rf-studio serve ridge.rfstudio
```

The command binds an ephemeral port on 127.0.0.1 and opens the map from an interactive
terminal. With `--json`, it returns a private `data.url` and continues serving until you
stop it. Anyone with the link on this machine can edit that file. Never log the URL.
Use `--dry-run` to validate a project without starting the server. See
[conflicts and saving](../../docs/user-guide.md#shared-local-workspace) and
[optional SPLAT! studies](../../docs/splat.md).

## Cloud authentication

To work with a team, ask the administrator of your [self-hosted server](../../docs/self-hosting.md)
for an account and the server URL. Replace the example URL below with yours.

```sh
rf-studio login --server https://studio.example.com --set-default
rf-studio whoami
rf-studio cloud projects
```

Cloud commands resolve their server in this order: `--server`, `RF_STUDIO_CLOUD_URL`, then the
default saved by `rf-studio login --server <url> --set-default`. The persisted default is stored at
`~/.config/rfstudio/cloud.json`; use `--server` or `RF_STUDIO_CLOUD_URL` to reach another server for
one command or session. There is no built-in default: when none of these is set, `login`, `logout`,
`whoami`, and `cloud ...` exit 2 with error code `server_not_configured` before any request.
`rf-studio diagnostics` and local project commands never need a server; diagnostics reports
`cloud.server` as `null` when none is configured.
`rf-studio login` uses the OAuth device flow: it prints the verification URL and code, then waits
until you approve the sign-in in the browser. On an interactive, non-JSON login, the CLI also asks
the platform browser to open the verification URL. The printed URL and code remain authoritative if
that best-effort opener fails.
Every cloud request has a 30-second deadline, adjustable on commands that make requests with
`--timeout <seconds>` up to 2,147,483 seconds.
Cloud failures exit with their real cause: usage errors (including no configured server) exit 2,
revision conflicts exit 5,
authentication/authorization failures (including expired or denied device authorization) exit 6, and
network failures, timeouts, rate limits, invalid responses, and server 5xx responses exit 9.
When a native OS credential provider is unavailable, credentials are stored by server origin at
`~/.config/rfstudio/credentials.json`. On POSIX systems, the CLI creates this file with mode `0600`
and refuses to read or overwrite it if group or other permissions are present. Windows does not
provide an equivalent POSIX mode check, so the CLI relies on the user's filesystem ACLs there.

Use `rf-studio whoami` to see the signed-in user's ID, email, and name; organization IDs, names, slugs,
and roles; the resolved server origin; and the stored token expiry status.
It is the single cloud connection-status command; there is no duplicate `cloud status` alias.
`rf-studio diagnostics` reports the resolved server, credential path and permission safety, credential
presence, and stored expiry without making a network request. `rf-studio logout` reports
`logged_out: true` and whether that origin actually had credentials in `had_credentials`.

Cloud project bindings are stored at `~/.config/rfstudio/cloud-bindings.json`. They are scoped by
server origin, so the same portable project's local ID can bind independently to staging,
production, or another Cloud deployment. A successful `cloud pull` records the binding
automatically. On a first push, accounts with multiple organizations must select the destination by
ID or slug with `--org <id-or-slug>`; single-organization accounts do not need the flag. Use
`rf-studio cloud bind <file> <projectId>` to adopt an existing cloud project explicitly. The command
verifies that the cloud project's local project ID matches the portable file before saving the
binding.

`login --json` keeps stdout to one final success or error envelope. While authorization is pending,
it writes one NDJSON progress object to stderr:

```json
{"type":"device_authorization","verification_uri":"https://…","user_code":"ABCD-EFGH"}
```

Native LINKPlanner export writes binary output to a new file:

```sh
rf-studio project export --project plan.rfstudio.json --format lpp -o plan.lpp --json
```

The CLI refuses to overwrite an existing destination. Use `-o` for LPP so binary bytes are not
mixed with terminal output.

## Build and install

Use Node.js 22.17.1 or later in the 22.x series, pnpm 10.28.2, Rust 1.97 and a C++
compiler. Rust builds the dataset cache and terrain model helpers for your platform.
Run these commands in the repository root. To include the browser map, activate
[Emscripten 4.0.23](../../packages/itm-wasm/README.md#build-and-use) and replace
`pnpm cli:build` below with `pnpm workspace:build` before packing.

```sh
pnpm install --frozen-lockfile
pnpm cli:build
node apps/cli/dist/cli.js version
```

To put `rf-studio` on your PATH, install the local package globally. The tarball includes
the bundled JavaScript and native helpers. Keep Node.js installed to run the CLI.

```sh
pnpm --filter @ayrical-rf/cli pack --out .artifacts/rf-studio.tgz
npm install --global ./.artifacts/rf-studio.tgz
rf-studio diagnostics
```

## Command model

```text
rf-studio version | diagnostics | guide | completion | mcp
rf-studio login | logout | whoami
rf-studio cloud projects | push | bind | pull
rf-studio open <file.rfstudio>
rf-studio project create | validate | info | open | export
rf-studio scenario list | get | compare | create | clone | update | archive
rf-studio equipment manufacturers | select | list | get | validate | create | update | transition
rf-studio equipment pattern preview | import
rf-studio site list | get | create | update | delete
rf-studio topology device|interface|prefix|address list|get|create|update|delete
rf-studio link list | get | create | update | delete | calculate
rf-studio rf design list|get|create|update
rf-studio rf calculation list|get
rf-studio rf calculate link|scalar|fspl|itm|gas|rain|multipath|diffraction|clutter
rf-studio profile analyze
rf-studio import inspect | preview | apply | project
rf-studio export package | geojson | kml
rf-studio report bom | licensing | acceptance | capacity
rf-studio dataset list | discover | download | status | inventory | discard
rf-studio history list | show | diff | state | status | undo
rf-studio history revision list | show | create | diff | restore
```

Run `rf-studio --help` for descriptions and global options. The `project open` command
is an alias for `project info`. Use the top-level `open` command to launch your operating
system's registered application for an existing `.rfstudio` file.

```sh
rf-studio open '/data/Customer Backhaul Ω.rfstudio' --json
```

### MCP server

The CLI package provides the local stdio server through its `mcp` command:

```sh
rf-studio mcp --project /absolute/path/customer.rfstudio.json --actor-id codex-operator --read-only
```

Standard output is reserved for MCP JSON-RPC messages. The process stays open until the client
disconnects or you press Ctrl-C.

### Project creation and inspection

Project creation never overwrites an existing file.

```sh
rf-studio project create '/data/Customer Backhaul Ω.rfstudio' --actor-id operator

rf-studio project validate --project '/data/Customer Backhaul Ω.rfstudio'
rf-studio project info --project '/data/Customer Backhaul Ω.rfstudio' --json
```

The project path is positional; `--project <path>` remains an equivalent explicit form. When
`--name` or `--id` is omitted, it defaults respectively to the filename stem (`Customer Backhaul Ω`)
or its lowercase hyphenated slug (`customer-backhaul`). Explicit values override those inferences.
`--actor-id` remains required because the revision-zero project records deliberate audit authorship.
Genesis creation does not accept `--reason` or `--idempotency-key`: exclusive new-file creation
provides retry safety, but it does not make actor identity optional.

`project validate` performs bounded decoding, legacy migration, checksum-chain validation, complete
history replay, checkpoint checks, graph validation, and RF-integrity validation. It accepts a safe
pipeline as well:

```sh
rf-studio project validate --input - --json < '/data/Customer Backhaul Ω.rfstudio'
```

### Reads and writes

Request bodies use the same field names as the documented MCP service. Supply JSON inline, from a
file, or from standard input. The CLI and MCP adapter consume one shared runtime schema registry,
so nested objects, defaults, trimming, numeric bounds, enums, and unknown fields are validated the
same way. `--read-only` is refused first, from the command's published `mutation` flag and before any
input is read. Payload validation then happens before project I/O and destructive confirmation;
invalid input therefore cannot trigger a prompt or mask itself as a missing project.

`COMMAND --help` prints the command's CLI options with required, required-or-inferred, conditional,
or optional status, plus its accepted top-level JSON fields, positional fields, and
mutation/destructive flags. `COMMAND --help --json` returns the same information in a stable
`contract` object. `option_schema` describes the command-line options and `input_schema` contains the
complete caller-authored JSON payload schema generated from the runtime validator. The JSON payload
schema omits the separately supplied write envelope. An ID may appear before `--help`, so the help
path used after a failed positional call remains command-scoped. Commands with multiple operands,
such as named-revision diff, disclose them in `positional_fields`. This lets scripts and agents
discover the public request boundary without inspecting the installed bundle or probing writes.

Built-in commands publish the same contract from the same validators: `terrain acquire` and the
`dataset` commands disclose their real payload schemas, `history diff` publishes both of its accepted
branches, and `project validate` publishes the portable project document's root rather than a
per-field payload. A builtin that publishes no `input_fields` refuses `--input`/`--input-json`
instead of ignoring it. `dataset` payloads are camelCase because the TNM product object is the
provider's own vocabulary, passed verbatim from `dataset discover` into `dataset download`.

```sh
rf-studio site create \
  --project customer.rfstudio \
  --actor-id operator \
  --reason 'Add surveyed north endpoint' \
  --input-json '{
    "site": {
      "id": "north",
      "name": "North",
      "location": {"latitude": 41.9, "longitude": -87.6},
      "structureHeightM": 30,
      "tags": []
    }
  }'

rf-studio site get north --project customer.rfstudio --json
```

Every post-genesis mutation requires an attributed `--actor-id` and non-empty `--reason`. Human
writes default to `--actor-type human`; the CLI generates a one-shot idempotency key and reads the
current revision when those options are omitted. Software agents must be explicit:

```sh
rf-studio site update north \
  --project customer.rfstudio \
  --actor-type agent \
  --actor-id codex-rf-planning \
  --expected-revision 12 \
  --idempotency-key issue-42-north-height-v1 \
  --reason 'Apply reviewed survey height from issue 42' \
  --input request.json \
  --json
```

Use `--dry-run` to execute the exact service mutation against an in-memory copy. Destructive
commands—including deletes, scenario archive, imports, and history undo—prompt on a terminal and
require `--yes` in noninteractive use; a non-persisting dry-run needs no confirmation. `--read-only`
rejects exactly the commands published as `mutation: true` — every service write, exclusive project
creation, `dataset download`, and `dataset discard` — before any input is read or a destructive
prompt is shown.

Genesis creation is the format's deliberate exception to the post-genesis write envelope. Its
provenance records actor, actor type, and creation time, while exclusive new-file creation supplies
retry safety; the current format has no genesis reason or idempotency fields. Track an agent's
creation rationale externally and do not treat a destination-exists conflict as permission to
replace the file.

### Equipment lifecycle and assignment

`rf-studio equipment select` ranks two fictional Example Radio models, Demo 5 and Demo 11.
The bundled specifications, channel limits and procurement parts are synthetic examples.
Use verified equipment data for real projects.

Create a draft with an
explicit `manufacturer`, `model`, `kind`, at least one provenance source, and only specifications
the source actually supplies. Drafts may be updated; `equipment validate` is read-only; lifecycle
transitions advance one step through `validated`, `reviewed`, and `published`. Do not label a
synthetic record as a real vendor SKU.

Devices bind radios and other equipment through `device.equipmentId`. RF link endpoints and durable
design chains may bind antenna/radio records through their documented equipment IDs. A pattern can
be previewed from explicit-unit CSV/JSON before `equipment pattern import`; import is confirmed,
audited, and allowed only while the target remains a draft.

```sh
rf-studio equipment create \
  --project customer.rfstudio \
  --actor-type agent --actor-id codex-rf-planning \
  --expected-revision 12 --idempotency-key equipment-radio-a-v1 \
  --reason 'Add the reviewed synthetic radio definition' \
  --input equipment-radio-a.json --json

rf-studio equipment validate equipment-radio-a \
  --project customer.rfstudio --read-only --json
```

### RF and profile semantics

- `link calculate LINK_ID` returns spherical distance and ideal free-space path loss from the stored
  endpoints. It returns explicit missing inputs and does not claim terrain, budget, or availability.
- `rf calculate link` is an ad-hoc spherical/FSPL/scalar-budget preview from explicit inputs.
- `rf calculate scalar|fspl|itm|gas|rain|multipath|diffraction|clutter` writes durable calculation
  evidence against a durable RF design. Missing or unsupported applicability is stored as blocked
  evidence rather than invented defaults.
- `profile analyze` verifies an Ayrical RF Studio terrain package before Fresnel/curvature analysis.
- `terrain acquire` obtains a checksummed package from the fixed USGS EPQS endpoint; `profile sweep`
  evaluates bounded antenna-height pairs over it. `rf coverage` performs bounded spherical/FSPL
  screening only and does not model terrain, clutter, interference, availability, or vendor radios.
- `rf itm capability` reports whether this installation includes the shared native NTIA ITM engine.
  `rf calculate itm` accepts checksummed terrain-package JSON bytes in `content` and explicit
  camelCase native inputs in `parameters`; see `--help --json` for the exact contract. It persists
  basic transmission loss, upstream commit, warnings, and the complete terrain evidence. Missing
  inputs or a missing platform helper produce blocked records without fallback calculations.

### Import, export, and reports

Inspect, preview, and apply read source files directly with `--format` plus `--source`, without
embedding them in JSON. Text formats (`csv`, `geojson`, `kml`) are sent as `utf8`; binary containers
(`kmz`, `lpp`) are read as bytes and canonically base64-encoded by the CLI:

```sh
rf-studio import inspect --project customer.rfstudio --format csv --source sites.csv --json
rf-studio import inspect --project customer.rfstudio --format lpp --source "LINKPlanner.lpp" --json
rf-studio import apply --project customer.rfstudio --format lpp --source "LINKPlanner.lpp" \
  --input-json '{"mapping":{"kind":"site","name":"places.attrs.name"}}' \
  --actor-id migration --reason "Migrate LINKPlanner sites" --yes --json
```

`--source` fills only the `source` envelope; mappings, relationships, and `scenario_ref` stay in the
JSON request. Supplying a `source` in both places, or a `format` that differs between `--format` and
the JSON request, is a usage error. Apply is create-only, atomic, audited, and reversible.
`import project` applies same-project state as one transaction; it does not merge histories or
change the scenario set. KML/KMZ point placemarks and LPP places migrate as sites; run a second
apply with a `{"kind":"link", ...}` mapping and a `{"kind":"link","linkKind":"ptp"}` application to
migrate the links against those sites. An imported link asserts only what the vendor file states —
frequency, channel width, antenna heights, and equipment it cannot resolve are persisted as
explicitly unresolved inputs, which `import preview` lists under `link_resolution` before you
commit.

Artifact output defaults to raw stdout in human mode and can be written only to a new file:

```sh
rf-studio export geojson --project customer.rfstudio --output - > customer.geojson
rf-studio export kml --project customer.rfstudio --output customer.kml
rf-studio export package --project customer.rfstudio --output backup.rfstudio --json
```

GeoJSON/KML uses the customer-safe profile by default. `--profile internal` is an explicit sensitive
export. KML is supported; KMZ and PDF are not. BOM/licensing/capacity reports can include formula-safe
CSV when the request sets `include_csv: true`; acceptance output is a blank `not-tested` package.
Every report requires `--generated-at` or `input.generated_at` for reproducibility.

### Datasets and history

`dataset list` returns the shared map-data registry. `dataset discover` calls the allowlisted USGS
TNM discovery service for explicit bounds and either `1-arc-second` or `1/3-arc-second` elevation.
Review a discovered product before passing that exact object to `dataset download` or
`dataset status`. The CLI keeps its cache and download policy under the `com.ayrical.rfstudio`
platform data directory.

```sh
rf-studio dataset discover --input discover.json --json > discovered.json
jq '{product: .data.products[0]}' discovered.json > reviewed-product.json

rf-studio dataset download --input reviewed-product.json --dry-run --json
rf-studio dataset download --input reviewed-product.json --json
rf-studio dataset status --input reviewed-product.json --read-only --json
rf-studio dataset discard --input reviewed-product.json --dry-run --json
rf-studio dataset discard --input reviewed-product.json --yes --json
```

The native helper permits only HTTPS GeoTIFF objects in the staged USGS TNM elevation path. It
checks the exact expected byte count, computes SHA-256, enforces a persisted cache quota, refuses
unsafe links/reparse points, and serializes writers across processes. Set `expected_sha256` in the
input when the provider digest is independently known; otherwise the returned digest proves the
cached bytes are stable, not that they match a separately authenticated provider checksum.

That expected byte count is not the product's `sizeBytes`. TNMAccess publishes sizes the download
host contradicts, so both commands first ask the helper to read the host's own `Content-Length` for
that exact URL, with redirects disabled and the same host allowlist. The reconciled length becomes
the cache key, the quota reservation, the resume total, and the length the transfer must match, and
the response reports `size_reconciled: true`, `size_source: "download-host"`, `declared_bytes`,
`authoritative_bytes`, and `provider_size_corrected`. `--dry-run` contacts nothing, so it reports
`size_reconciled: false` and a request built from unverified provider metadata.

The two commands diverge when the host cannot be reached:

- `dataset download` fails closed with the helper's typed error. Bytes cannot be transferred
  against a length nothing confirmed.
- `dataset status` writes nothing, so it degrades instead of failing. It exits zero, inspects the
  cache under the product's provider-declared identity, and reports `size_reconciled: false`,
  `size_source: "provider-declared"`, `reconciliation_error`, and a `limitations` array. No
  `authoritative_bytes` is emitted, because none was established. When that inspection finds
  nothing, the limitation says so plainly: bytes cached under a host-corrected size cannot be ruled
  out offline, so the entry's state is undetermined rather than empty.

`dataset status` changes no disk state and still works offline: a
missing product does not create the cache or policy path. A
download interrupted with Ctrl-C may leave a partial file; the next exact request validates it
before resuming or safely restarts.

`dataset inventory` lists what the managed cache holds — complete, partial, and abandoned
entries — reading only local disk. It contacts no provider, takes no input, and never creates the
cache directory, so an empty inventory means nothing is cached rather than that a cache was just
made. It is the only way to see an entry whose product has fallen out of discovery. Entries record
the provider facts (`sourceId`, title, covered bounds) from schema 2 onward; entries written by
schema 1, and files stranded without metadata, report `product: null` rather than inventing facts.
The destination is reported as `managed-application-cache`: it is not user-selectable, because the
native layer must own the path to enforce quota, keep every write inside the managed directory, and
promote files atomically.

`dataset discard` removes one reviewed product's cached and partial bytes. It is published as
`mutation: true, destructive: true`, so `--read-only` refuses it and noninteractive use requires
`--yes`. It names the entry by the same reviewed product object the download used — there is no
raw cache-key input, so a discard can only ever target an entry the URL allowlist would have
permitted downloading. `--dry-run` reports the resolved `cache_key` without creating or removing
anything. The result names each managed file it removed and the recomputed `cache_used_bytes`, so
a repeated discard truthfully reports `discarded: false` rather than claiming a second deletion.
Discarding an entry that a download currently holds fails as retryable `lock_contention` rather
than stranding the writer.

Like `dataset status`, discard reconciles the size first, because a cache entry is addressed by its
host-reconciled length. It degrades rather than failing closed, so a cache can still be cleaned up
offline, and it labels what that costs: `cache_state` is `determined` when the host confirmed the
size, `partially-determined` when bytes under the provider-declared size were removed but a copy
under a host-corrected size cannot be ruled out, and `undetermined` when nothing was removed and
neither can be ruled out. An unreconciled discard that removes nothing is never reported as a clean
cache.

There is deliberately no CLI cancel command: durable cross-process cancellation does not exist, so
cancellation is process-local. Interrupt the running downloader, then resume or discard the
retained partial data. Do not delete cache files behind a running downloader. Use
`--cache-dir` and `--policy-path` together when an isolated cache is required. Download output calls
the artifact `opaque-geotiff-bytes` and sets `engineering_ready: false`; caching does not qualify the
file for RF analysis.

Ayrical RF Studio history is an append-only audited ledger, not Git:

- `history list` and `history show TRANSACTION_ID` expose recorded transactions.
- `history diff TRANSACTION_ID` exposes that transaction's exact before/after events only.
- `history diff --from N --to M` exposes a bounded structural diff between numeric revisions.
- Numeric endpoints can instead be supplied together as `left_revision` and `right_revision` in
  JSON input; do not mix JSON endpoints with `--from`/`--to`.
- `history state --revision N` reconstructs exact state at a revision.
- `history status` reports head revision/checksum and named-revision count; no working tree exists.
- `history undo TRANSACTION_ID` appends a conflict-checked compensating transaction; it never erases
  history. Undoing the compensating transaction provides redo behavior when still safe.
- `history revision create --name NAME` appends an immutable label for the current revision.
- `history revision list|show` reads those labels; `history revision diff LEFT RIGHT` compares their
  captured revisions with the same bounded structural contract. JSON pipelines may instead supply
  both `left_revision_id` and `right_revision_id`; do not mix positional and JSON endpoints.
- `history revision restore REVISION_ID --input restore.json` materializes historical scenario work
  as a new current scenario. It does not move the ledger head backward and intentionally omits RF
  designs and calculation evidence that cannot be safely transplanted.

Structural diff defaults to at most 10,000 changed entities and 100 changed paths per entity. The
CLI also defaults to a 10 MiB serialized response limit. Tighten these with `--max-changes`,
`--max-paths-per-change`, and `--max-serialized-bytes`; full counts remain available when the change
array is truncated. Diffs contain identities, change kinds, fingerprints, and paths—not full entity
bodies. A numeric diff is project-wide unless `--scenario ID` or `scenario_ref` in JSON explicitly
scopes it. A named diff infers scenario scope only when both markers name the same scenario;
otherwise it is project-wide unless explicitly scoped. Branch, merge, reset, and
dirty-working-tree semantics are not present.

## Machine output and exit codes

`--json` writes exactly one JSON document plus a newline to stdout. Diagnostics and `--verbose`
messages go to stderr. Do not combine `--json` with raw artifact output to `--output -`.

```json
{"schema_version":1,"ok":true,"command":"site list","data":{"sites":[],"count":0,"revision":0}}
```

Errors use the same envelope with `ok: false`, stable codes, and a nonzero exit status.

| Exit | Meaning |
|---:|---|
| 0 | Success |
| 2 | Command/option usage error |
| 3 | Invalid input or project |
| 4 | Requested record not found |
| 5 | Revision, idempotency, dependency, or lock conflict |
| 6 | Read-only, feature, project, or scenario authorization failure |
| 7 | Destructive confirmation required or cancelled |
| 8 | Filesystem I/O failure |
| 9 | Network, discovery, rate-limit, or remote protocol failure |
| 10 | Unexpected internal failure |

## Shell completion

Completion scripts contain no project data and write only to stdout.

```sh
rf-studio completion bash > ~/.local/share/bash-completion/completions/rf-studio
rf-studio completion zsh > ~/.zfunc/_rf-studio
rf-studio completion fish > ~/.config/fish/completions/rf-studio.fish
rf-studio completion powershell > "$HOME/Documents/PowerShell/rf-studio-completion.ps1"
```

## CLI or MCP?

Use the CLI for shell scripts, CI jobs, one-shot local automation, explicit file/artifact pipelines,
native dataset caching, and environments where installing an MCP client is unnecessary. Use MCP for
an interactive agent session that benefits from tool discovery, protocol schemas, capability
filtering, and a long-lived project/scenario scope. Both call the same application services; the
named-revision seam is application-level but is not registered as an MCP tool yet. Do not alternate
concurrent writers against one project file without handling revision/lock conflicts.
