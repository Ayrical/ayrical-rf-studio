# Ayrical RF Studio MCP server

Local stdio MCP access to one explicit Ayrical RF Studio portable project file. The server follows the
connection-scoping pattern popularized by the Supabase MCP server: narrow project/scenario scope,
read-only mode, and feature-group filtering determine which tools are advertised. Authorization is
also rechecked inside every handler.

[Build the CLI](../cli/README.md#build-and-install) and run `rf-studio mcp` to work
on a local file without an account. For shared projects, connect to your team's
[self-hosted server](../../docs/self-hosting.md).

See the [agent guide](../../docs/agent-guide.md) for import, editing and export examples.
Each connection also receives workflow instructions in the MCP `instructions` field.

## Hosted import

The self-hosted server (`apps/server`, [self-hosting](../../docs/self-hosting.md)) imports
`@ayrical-rf/mcp-server/hosted` for its `/mcp` endpoints. Its bundle and tests resolve the `development`
condition, which selects `src/hosted.ts`; other Node consumers keep the built `dist/hosted.js`.

## Library and conformance harness

`@ayrical-rf/mcp-server` is a library-only package. The supported launcher is the `mcp` command in
`@ayrical-rf/cli`:

```sh
pnpm --filter @ayrical-rf/cli build
node apps/cli/dist/cli.js mcp \
  --project /absolute/path/customer.rfstudio.json \
  --project-ref customer-project-id \
  --actor-id codex-operator \
  --features projects,topology,rf,history,imports,catalog,reports
```

Add `--read-only` for analysis-only agents or `--scenario-ref proposed-west` to constrain all
scenario-aware reads and writes. `--project` and `--actor-id` are mandatory. Use a stable,
attributable actor ID; do not put a shared label such as `agent` there.

The package still builds `src/cli.ts` as an isolated test harness for the stdio conformance suite;
it is not shipped as a command. The CLI launcher accepts the project, actor, scope, read-only, and
feature-group options shown above.

The executable reads and atomically replaces only the configured project file. Tool inputs cannot
provide filesystem paths, URLs, SQL, or shell commands. External exports are passed as bounded UTF-8
text or canonical base64 bytes; the server never opens a path supplied by a tool call.

The configured project path may be absent when the server starts. That pending connection exposes
only `create_project` (plus CLI-hosted `get_diagnostics`), so an MCP-only client can create the file
at the already-fixed path and continue on the same connection. An existing invalid file still fails
startup. A read-only pending connection cannot create the file and must be reconfigured for write
access or pointed at an existing project.

## External export flow

1. `inspect_import` accepts an explicit `csv`, `geojson`, `kml`, `kmz`, or `lpp` format and source encoding. KMZ and LPP use canonical base64. It returns
   the exact-byte SHA-256, detected fields/geometry, parser version, and diagnostics.
2. `preview_import` also requires an explicit site/device/IP/link field mapping. It returns normalized
   records and statistics without changing the project. A link mapping is accepted only for the
   vendor-migration formats (`kml`, `kmz`, `lpp`), and a device or IP mapping only for the
   column-mapped ones.
3. Device imports require an explicit role and a map from normalized source-site keys to existing
   project site IDs. IP imports likewise require an address role, device resolution, and an explicit
   kind when a named interface must be created. The preview returns the original bounded source
   relationship values alongside normalized keys for review.
4. Link imports require an explicit `linkKind` and sites that already exist, because a link resolves
   its endpoints against them — apply the sites first. The preview returns `link_resolution`: per
   link, exactly which RF inputs will be persisted with a value and which will be persisted as
   explicitly unresolved references. Nothing absent from the vendor file is defaulted, and an RF
   calculation over a link with unresolved required inputs is blocked with those inputs named. An
   equipment reference binds only through an explicit `equipmentIds` map from the verbatim vendor
   token to a project equipment record.
5. `apply_import` applies every normalized site, device, interface, prefix, IP, or RF link record in
   one transaction and records the actor, source SHA-256, parser/normalizer versions, and reason. It is
   create-only: a normalized ID that already exists is a package-layer collision and blocks the
   entire apply instead of overwriting coordinates or other dependencies. Its response includes a
   directly executable `revert_transaction` request and a complete effect list.

Duplicate, rejected, malformed, over-limit, invalid-UTF-8, or otherwise error-diagnosed records
block the whole apply; partial imports are not allowed. Portable Ayrical RF Studio project JSON remains
available through `import_project_package` and uses its own versioned project validation.

## Write contract

Every post-genesis mutating tool requires the `history` feature and:

- `expected_revision`: optimistic-concurrency precondition;
- `idempotency_key`: stable retry key, persisted in the transaction identity;
- `reason`: audit explanation.

`create_project` is the deliberate genesis exception: it accepts optional `name` and `id` only,
uses the actor fixed at connection time, and has no write envelope. Creation is exclusive and never
overwrites a file that already exists.

The response includes the committed transaction and revision, affected entity versions, warnings,
and exact `revert_transaction` arguments: `transaction_id`, current `expected_revision`, a
deterministic `idempotency_key`, and a default audit `reason`. The returned object can be passed to
`revert_transaction` unchanged. An idempotent retry returns the original transaction even when its
original expected revision is now stale. Reusing a key for a different payload or reason is rejected.

Each mutator advertises its complete effect-feature set and authorizes all of it before building a
transaction. Topology site/device edits and catalog updates include `rf` where reconciliation can
update durable RF records; scenario clone includes `projects`, `topology`, and `rf`; package import
includes every feature it may change. RF links are owned by `rf` consistently for mutation and
reversal.

Every tool registration declares an output schema. Handler-level failures return `isError: true`
with structured `code`, `message`, and `retryable` fields plus available revision, feature,
authorization-scope, or field-issue context. Callers should branch on stable codes rather than
message text.

If atomic replacement succeeds but a later durability confirmation fails, the server returns
retryable `commit_outcome_unknown`. Retry the identical request with the same idempotency key; the
ledger resolves it as an idempotent replay without committing a duplicate.

MCP SDK request-schema validation happens before the Ayrical RF Studio handler and therefore returns the SDK's
unstructured `isError` tool result instead of this structured handler envelope.

## Scenario lifecycle and scope

The `projects` feature group exposes `list_scenarios`, `get_scenario`, and unscoped factual
`compare_scenarios` reads. `get_scenario` can return a bounded exact materialized state. A
`baseScenarioId` is lineage metadata only: no read, report, or clone implicitly inherits or overlays
base entities.

Agents use `create_scenario` for an empty draft, `clone_scenario` for an atomic materialized topology
copy with deterministic rewritten IDs, `update_scenario` for metadata and reviewed lifecycle
transitions, and `archive_scenario` for non-destructive retention. A clone deliberately omits exact
RF design and calculation evidence whose input checksums reference source topology IDs; the response
reports those omissions and agents must recreate and rerun the engineering evidence.

Archived scenarios remain readable but are immutable across topology, imports, RF records, package
imports, referenced shared-equipment changes, and transaction reversal. Restore is an explicit,
audited, state-only `archived → draft` transition before any other edit. Whole-project import cannot
change the scenario array and therefore cannot bypass lifecycle or lineage rules.

On a scenario-scoped connection, `get_project` returns only the scoped scenario summary/counts and
`export_project_package` returns a clearly labeled, history-free exact scenario snapshot rather than
cross-scenario portable history. Transaction list/get results omit out-of-scope transactions and
redact out-of-scope events from mixed transactions. A scoped result is explicitly labeled
`view: "scenario-transaction"` and `integrity: "redacted"`; it omits `commandChecksum` and
`chainChecksum` because those fields authenticate the complete transaction, not a filtered view.
Reversal uses the same canonical transaction-scope analysis as list/get, then rechecks every
affected entity's feature authorization before committing its compensating transaction.

`export_project_package` defaults to `response_mode: "inline"` for backward compatibility. For
large projects, use `response_mode: "validated-manifest"`: the server generates the same bytes,
reopens and integrity-checks them with the canonical parser, verifies deterministic re-export, and
returns the filename, media type, SHA-256, byte length, scope, and compact validation receipt
without duplicating the package content into the tool response. This validates the export but does
not retrieve its bytes; stateless chunked retrieval remains a separate capability gap.

Set `format: "lpp"` to export a native LINKPlanner 3.1 project. Inline LPP content is canonical
base64 with `content_encoding: "base64"`; the receipt is computed from the decoded bzip2 bytes and
records a native re-import plus byte-determinism check. Missing vendor antenna/equipment provenance
is never fabricated by the writer.

## Equipment catalog flow

The `catalog` feature group includes a synthetic demonstration catalog. `select_radios`
ranks the fictional Example Radio models Demo 5 and Demo 11. The specifications,
channel limits and parts are examples. Use verified equipment records for real projects.

Use `create_equipment_draft` to add a sourced record to the project. Each record stores
catalog metadata and lifecycle history in its versioned `specifications` object.

Use `preview_antenna_pattern` to inspect explicit-unit CSV/JSON diagnostics, normalized points, and
source SHA-256 without mutation. `import_antenna_pattern` applies only a clean preview in a reversible
transaction. Complete azimuth/elevation cuts remain in versioned metadata while the existing project
antenna field receives its compatible azimuth cut.

Lifecycle transitions advance exactly one step:

`draft → validated → reviewed → published → superseded`

Publishing cannot skip validation or review, and missing source provenance blocks validation. All
catalog writes use the same revision, idempotency, reason, authorization, and reversal contract as
topology writes.

## Reporting flow

The read-only `reports` feature group provides four deterministic report tools. Every call requires
an explicit ISO `generated_at` value so the same project revision, scenario, inputs, and timestamp
produce the same structured report:

- `generate_bom_report` counts only equipment explicitly assigned to devices or RF endpoints and
  warns about unassigned devices and unpublished catalog records. Procurement examples use synthetic parts.
- `generate_us_licensing_worksheet` is a U.S. planning worksheet with missing-input diagnostics. It
  is **not** an FCC filing or a frequency-coordination result.
- `generate_acceptance_test_package` emits blank commissioning sheets whose results remain
  `not-tested`; it never represents that field validation occurred.
- `generate_capacity_report` requires explicit per-link engineered and required capacity, a
  non-empty source, and optional sourced observed peak/confidence values. Inputs are bounded and
  out-of-scope link IDs are rejected. Links without inputs are reported as unmodeled; the tool never
  infers or invents capacity.

BOM, licensing, and capacity calls accept `include_csv: true`. CSV output is formula-safe, bounded
to 5 MiB, fingerprinted with SHA-256, and returned alongside the structured JSON report. Project
scope is always checked. Passing `scenario_ref` narrows a report when the connection is not already
scenario-scoped; a scenario-scoped connection cannot request another scenario.

## Current vertical slice

- Project summary and portable package export
- Audited scenario list/get/create/materialized-clone/update/archive plus factual comparison
- Site, device, network-interface, IP-prefix, and IP-address list/get/create/update/delete
- RF-link list/get/create/update/delete with validated site/device/interface/equipment relationships
- Durable RF-design list/get/create/update and RF-calculation list/get with scenario scope
- Transaction list/get/revert
- Ad-hoc geodesic/free-space/scalar previews plus audited durable scalar link-budget and stored-link
  ideal-FSPL tools
- Audited durable P.676 gas, P.530/P.838 rain, P.530 deep non-selective multipath, P.530
  average-terrain diffraction screening, and P.2108 terrestrial statistical clutter attempts
- External CSV/GeoJSON inspect/preview and atomic site/device/IP apply with explicit relationships
- Sourced equipment drafts, antenna-pattern preview/apply, and reviewed catalog lifecycle
- Deterministic BOM, U.S. licensing worksheet, blank acceptance-test, and sourced capacity reports
- Portable project package export/apply

`calculate_stored_rf_link` uses only endpoint coordinates and frequency from the stored record. It
returns spherical geodesic distance and ideal FSPL, sets link budget and availability to `null`, and
lists the missing gain, loss, receiver, terrain, propagation, and reliability inputs. The separate
ad-hoc `calculate_link` accepts explicit scalar-budget inputs. Neither result may be represented as a
complete licensed-microwave design.

### Durable RF engineering records

The read-only `sweep_terrain_heights` tool evaluates bounded antenna-height pairs over a verified
terrain package, while `evaluate_coverage` performs bounded ideal-free-space candidate screening.
With the default `datasets` feature enabled, `acquire_terrain_profile` obtains a checksummed package
from the fixed USGS EPQS endpoint for immediate in-session analysis; packages can also come from CLI
`terrain acquire`. Omit `datasets` from `--features` to remove terrain/dataset egress and
managed-cache access entirely.

On a `--scenario-ref` connection, terrain endpoint site IDs resolve only among the sites visible to
`list_sites`; an unknown or out-of-scope endpoint returns `not_found` before any provider request.
Unscoped and branch-mode connections may resolve sites across scenarios. Explicit coordinates are
still accepted and do not resolve project sites; scenario scope is not a geographic boundary.

The two read-only switches intentionally differ: CLI `--read-only` refuses `dataset download` and
`dataset discard` because those CLI commands declare `mutation: true`, while MCP `--read-only`
protects only the project ledger and therefore still permits its managed-cache download/discard
tools when `datasets` is enabled.

`create_rf_design` stores an explicit revision-1 RF input snapshot associated with one stored link.
`update_rf_design` advances that design revision rather than silently replacing its meaning. Both
tools validate endpoint/catalog/terrain references through the portable-project schema and replace
caller attribution with the connection's stable agent identity. Incomplete designs require a
structured missing-input list; ready designs require at least one named requested model and no
missing inputs.

`calculate_and_persist_scalar_link_budget` accepts every scalar independently. Transmit power,
both gains, path loss, and every cable/miscellaneous loss must be explicit, including zero values.
If any is absent, the tool commits a `blocked` record without invoking the model. If only receiver
sensitivity is absent, it commits a `partial` received-power result and explains that fade margin
and pass/fail are unavailable. `calculate_and_persist_stored_link_fspl` uses the durable design's
exact `path.distanceKm` and `path.frequencyMHz` snapshot. It blocks when either is absent rather
than substituting mutable link geometry, and labels the result as ideal unobstructed FSPL rather
than terrain or availability analysis. Web client stored-link actions first snapshot current endpoint
geometry into that same durable design shape through the shared `@ayrical-rf/rf-project` workflow.

Every persisted attempt records the exact normalized input object, SHA-256 input checksum, model
ID/version/implementation, references, warnings or structured missing-input/failure evidence,
calculation time when a model ran, and audited provenance. Calculation IDs are immutable: reruns use
a new ID. The gas, rain, multipath, average-terrain diffraction, and terrestrial-clutter tools use
this same write contract and therefore require `calculation_id`, `design_id`, revision,
idempotency key, and reason. Their response includes both the audited transaction/reversal and the
durable calculation outcome. Missing or unsupported applicability becomes `blocked`; model
exceptions become `failed`; usable output becomes `complete` (or `partial` where a model produced
bounded output but still lacks a required fact).

Advancing a design revision or changing a stored link engineering dependency marks prior
complete/partial outputs `stale` in the same transaction. Calculation list/get performs an
additional live fingerprint check and will project any mismatched output as `stale`, never as a
fresh `complete` result. Blocked or failed non-results cannot satisfy the portable format's
stale-result invariant, so the current snapshot may remove them while their exact before-images
remain reversible in audited transaction history.

The advanced durable RF tools have bounded schemas and accept optional explicit input provenance
where the underlying model supports it:

- `calculate_multipath_outage` requires caller-supplied antenna/terrain geometry and flat fade
  depth. It never invents `K`, `dN75`, tree exclusion, or the `k = 1.33` grazing-clearance fact;
  absent values persist a `blocked` attempt. Its calculated value is deep, non-selective clear-air
  exceedance for the average worst month—not annual or combined service availability.
- `calculate_average_terrain_diffraction` exposes only the P.530 average-terrain screening
  approximation. Unstated terrain/clutter applicability and unsupported knife-edge, smooth-Earth,
  or irregular terrain persist `blocked` evidence because geometry-specific P.526 methods are not
  implemented.
- `calculate_terrestrial_clutter` exposes P.2108 urban/suburban low-terminal statistics. The caller
  supplies the location percentile, cluttered-terminal count, environment, height condition, and
  whether another model already accounts for clutter. Double counting persists a `blocked` attempt.

`import_project_package` remains one ordinary audited transaction. Project-core automatically
stales calculations when imported coordinate, frequency, or other fingerprinted engineering fields
change; the MCP read boundary independently fails closed on a mismatch. Package import and every RF
calculation mutation are covered by the minimal-feature/reversal conformance matrix.

Scenario scoping is inherited through parent relationships: interfaces derive scope from devices,
and IP addresses derive scope from interfaces and devices. Lists omit out-of-scope descendants and
direct gets fail closed. Parent deletion is rejected while a device, interface, IP address, or RF
link still references it; callers must explicitly delete or move dependents first.

## Shared-file concurrency and crash limits

File writes use a same-directory exclusive lock file, exact loaded-byte SHA-256 and project-revision
checks inside the lock, a synced temporary file, atomic replacement, and directory sync where the
OS permits it. The project and lock targets must be non-symlink regular files. A bounded wait
prevents an MCP request from hanging indefinitely. Active and expired lock files are never moved or
removed automatically; both fail closed until the owning writer releases the lock or an operator
removes an abandoned lock after confirming that every writer has stopped.

This is cooperative locking: every writer sharing the file must use the same repository protocol.
An unrelated process can still replace the file, but exact content-digest, revision, and inode checks
make the current write fail closed when that race is observed. A process crash can leave an
operator-recoverable lock; lease timestamps are diagnostic only and never authorize automatic
takeover. Atomic rename and directory syncing provide strong local-filesystem durability, but
network filesystems may not provide equivalent lock, rename, or fsync semantics.

One inbound newline-delimited protocol frame is limited to 64 MiB. The stdio reader retains bounded
chunks and assembles them once, so an unterminated or adversarial stream cannot grow memory without
limit. Large response bounding and pagination are tracked separately because a write response must
not be rejected after its transaction commits.
