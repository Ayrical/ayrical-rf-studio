# MCP design

Status: local stdio server implemented for one explicit portable-project file. The self-hosted
Ayrical RF Studio server serves the same server over Streamable HTTP for every project the user can access at
`/mcp`, and for one pinned cloud project at `/mcp/:projectId` ([self-hosting](self-hosting.md#mcp-clients)). The remaining engineering/document surfaces listed below
are not implemented.

## Governing contract

The MCP server exposes typed planner operations under immutable connection scope. A connection has
an attributed actor ID, project and optional scenario boundary, read-only flag, and enabled feature
groups. Input validation, optimistic revision checks, idempotency, atomic persistence, append-only
audit history, and compensating transactions apply to every supported write.

Every successful mutation is reversible by the same connection. This is enforced before a
transaction builder runs: a mutator declares all feature groups its transaction can affect, including
reconciliation and cascade effects, and the connection must hold every declared feature plus
`history` to execute the returned reversal request. `revert_transaction` also checks the actual
features and scenario impact of every recorded event before it commits a compensating transaction.

## Transport and scope

The implemented transport is local stdio. The CLI requires `--project` and `--actor-id`; optional
`--project-ref`, `--scenario-ref`, `--scenario-mode branch`, `--read-only`, and `--features` narrow
the capability. An existing
project is validated and bound before the handshake as before. An absent path (specifically
`ENOENT`) starts pending; an existing invalid path is still a startup error. Tools are filtered when
registered and authorization is repeated in service handlers. Tool inputs cannot name filesystem
paths, URLs to fetch, SQL, or shell commands.

### Pending-bind project creation

An MCP-only client may register the future absolute project
path first. While that path is absent, the writable connection advertises only `create_project` and
CLI-hosted `get_diagnostics`. `create_project` accepts optional `name` and `id`, never a path, and
uses the connection actor. Defaults and revision-zero bytes share the CLI `project create` genesis
path. Genesis is the format's deliberate write-envelope exception: exclusive new-file creation
supplies retry safety, and no transaction, reason, expected revision, or idempotency key exists yet.
After creation, the server re-evaluates the same registration declarations and enables the full
surface for the connection scope.

A pending read-only connection cannot create its file and says so directly. Every other pending tool
is known-but-unavailable with `project_not_yet_created` and tells the caller to use `create_project`
or bind an existing file. Option (a), documenting CLI-only creation, was rejected because it strands
MCP-only clients such as desktop chat hosts. Option (c), hosted account/project discovery, is now the
hosted `/mcp` account connection; local connections still bind one file.

### Scenario-first steering and branch posture

Unscoped writable connections no longer silently choose baseline. Every scenario-taking write goes
through one shared decision. If baseline is the project's only scenario, an omitted target is the
bootstrap carve-out: the write lands in baseline and adds the exact warning “Wrote to baseline
(main). Create a scenario for changes you want reviewed separately.” This preserves revision-zero
project setup and the two-pass sites-then-links import recipe. If any additional scenario exists,
omission returns structured `scenario_required` reasons naming both valid actions: create or clone a
scenario and write there, or explicitly pass baseline to edit main. An explicit baseline target is
intent and never receives the implicit-fallback warning.

The carve-out is intentionally based on project shape, not actor type or elapsed time. Fresh files
must remain bootstrappable without requiring an empty throwaway branch before the first import, but
the allowance disappears as soon as choosing baseline could overwrite the user's implied scenario
choice. Preview responses continue to name their resolved `target_scenario_ref`; only committed
implicit writes carry the past-tense warning.

`--scenario-mode branch` is a mutually exclusive alternative to strict `--scenario-ref`. Branch
reads are unscoped, while `create_scenario`, `clone_scenario`, `compare_scenarios`, and
`restore_scenario_from_revision` remain available. Before persistence, every transaction's canonical
scenario impact is checked: all affected scenarios must be non-baseline and their stored creation
`provenance.actorId` must equal the connection's `--actor-id`. Ownership therefore survives server
restart and reconnect; it is not session state. Baseline, another actor's scenario, and project-wide
transactions are refused with structured fixes to create/clone an owned scenario or reconnect
unscoped. `--read-only` composes as unscoped reads with no ledger writes. Strict scenario scope and
its scenario-tool availability remain unchanged.

The server enforces and documents the policy; registrations opt in with `--scenario-mode branch`.
The protocol depends only on durable ledger attribution, not on client state.

The `datasets` group is included by default. Omitting it (for example,
`--features projects,topology,rf`) removes the complete family and is the server's terrain/dataset
egress and managed-cache off switch. `--read-only` is intentionally narrower: it protects the
portable project ledger and does not gate dataset acquisition, download, or discard, which touch
only fixed/allowlisted providers and the managed local cache. These cache effects do not take the
project write envelope and do not appear in `MUTATING_TOOL_EFFECT_FEATURES`.

The self-hosted server provides a Streamable HTTP endpoint with OAuth 2.1 bearer tokens. It reuses these registrations, schemas, error
codes, and authorization checks.

### Hosted account connection

`<server>/mcp` is one connection for every cloud project the user can access. It is also the OAuth
protected resource and token audience (`RF_STUDIO_PUBLIC_URL` plus `/mcp`), so no new resource or
consent exists.

- **Stateless routing.** Every project tool advertised on `/mcp` takes a required `projectId` (a
  cloud project id). The server reads and strips it, runs the same gate as `/mcp/:projectId`
  (`authorizeHostedProject` in `apps/server/src/hosted-mcp.ts`), and dispatches the unchanged call to
  a server bound to that project. There is no current project between calls.
- **Account tools.** `list_projects` returns every organization the user belongs to and its
  projects, with the user's role and whether writes are allowed. `create_project` (name, optional
  description, `orgId` required only with more than one membership) builds genesis with the shared
  `createProjectGenesis` and registers it through the same function and gates as
  `POST /api/v1/orgs/:orgId/projects` (editor role). It is not idempotent.
- **Discovery needs no project.** `initialize`, `tools/list`, and resources answer without a project.
  `tools/list` shows a writer's view of every project tool; enforcement is per call.
- **Refusals are tool errors.** A missing project and a project in an organization the user is not in
  return the same `not_found`, so existence does not leak. Role refusals return
  `authorization_denied` naming the required role.
- **One message per request.** JSON-RPC batch arrays get `-32600`; MCP 2025-06-18 removed batching.
  `/mcp/:projectId` keeps its existing behavior.
- **Reserved name.** No project tool may declare its own `projectId` input; a contract test and a
  runtime check enforce it.

Rejected: an `open_project` tool that selects a project for the rest of the session. It needs
server-side MCP session state on a stateless endpoint, and it breaks silently when a client drops or
restarts the session, sending later calls to no project or the wrong one.

## Launcher and packaging

Run `rf-studio mcp` or `node apps/cli/dist/cli.js mcp` for local projects.
The CLI supplies native dataset helpers to `@ayrical-rf/mcp-server`.
The conformance suite uses `apps/mcp-server/src/cli.ts` to test the library independently.
When the built helper is absent (a repository checkout before
`scripts/build-cli-native-helper.mjs`), dataset capability is reported as `native-helper-missing`,
never a spawn failure.

## Feature and effect ownership

| Registered feature | Implemented surface | Mutation effect features |
| --- | --- | --- |
| `projects` | Genesis creation, project reads, and scenario lifecycle | Genesis: exclusive revision-zero file creation without an envelope; scenario create/update/archive: `projects`; clone: `projects`, `topology`, `rf` |
| `topology` | Sites, devices, interfaces, IP prefixes/addresses | `topology`; site/device changes add `rf` where reconciliation can affect durable RF records |
| `rf` | RF links, RF designs/calculations, RF models | `rf`; `rfLink` is consistently RF-owned for writes and reversal |
| `history` | Transaction list/get/revert | `history`, then dynamic authorization of every target event feature |
| `imports` | External inspect/preview/apply and portable-package apply | External apply: `imports`, `topology`; package apply: `imports`, `projects`, `topology`, `rf`, `catalog` |
| `catalog` | Equipment lifecycle and antenna patterns | `catalog`; updates/lifecycle/pattern changes add `rf` because they may reconcile durable RF records |
| `reports` | Deterministic reports | Read-only |
| `datasets` | EPQS terrain acquisition; TNM registry/discovery; native-helper cache download/status/inventory/discard | Local-cache effects only; never a project-ledger mutation |

The effect set is protocol-visible as `rfstudio/effect-features` registration metadata. It is
deliberately conservative: authorization covers every feature a valid invocation might emit, not
only what one particular fixture happened to emit.

## Structured gated-tool unavailability

Tool discovery and invocation have
three distinct outcomes. `tools/list` still exposes only tools available to the connection. Calling
a name in `TOOL_INVENTORY` that registration disabled returns a tool-level `isError: true` result
with `code: "tool_unavailable"`, a human operator fix, and every applicable reason:
`project_not_yet_created`, `read_write_required`, `missing_feature_groups` (with the complete missing set),
`not_supported_by_server`, or `out_of_connection_scope`. Calling a name outside `TOOL_INVENTORY`
remains protocol `-32602`, preserving the distinction between a fixable connection gate and a typo
or client/server version mismatch.

Registration remains the single source of truth. `PlannerContractMcpServer` derives primary feature
ownership from `featureForTool`, write/history requirements from `MUTATING_TOOL_EFFECT_FEATURES`,
and receives only adapter-presence and unscoped-only facts beside the tool's registration. The same
declaration both disables the tool for SDK listing and produces call-time reasons; server creation
fails if any inventory entry lacks a declaration. Handler authorization is deliberately unchanged:
a visible tool whose invocation lacks an effect feature still returns `authorization_denied`.

## Implemented tool inventory

The following marker-delimited inventory is checked against live registration metadata in the MCP
test suite.

<!-- tool-inventory:start -->

- Projects/scenarios: `create_project`, `get_project`, `validate_project`, `get_diagnostics`,
  `export_project_package`, `list_scenarios`, `get_scenario`, `compare_scenarios`,
  `preview_scenario_merge`, `merge_scenario`,
  `create_scenario`, `clone_scenario`, `update_scenario`, `archive_scenario`,
  `restore_scenario_from_revision`
- History: `list_transactions`, `get_transaction`, `revert_transaction`, `list_named_revisions`,
  `get_named_revision`, `compare_revisions`, `compare_named_revisions`, `create_named_revision`
- Topology: `list_sites`, `get_site`, `create_site`, `update_site`, `delete_site`, `list_devices`,
  `get_device`, `create_device`, `update_device`, `delete_device`, `list_interfaces`, `get_interface`,
  `create_interface`, `update_interface`, `delete_interface`, `list_ip_prefixes`, `get_ip_prefix`,
  `create_ip_prefix`, `update_ip_prefix`, `delete_ip_prefix`, `list_ip_addresses`, `get_ip_address`,
  `create_ip_address`, `update_ip_address`, `delete_ip_address`
- RF records/models: `list_rf_links`, `get_rf_link`, `create_rf_link`, `update_rf_link`,
  `delete_rf_link`, `list_rf_designs`, `get_rf_design`, `create_rf_design`, `update_rf_design`,
  `list_pmp_evaluations`, `get_pmp_evaluation`, `evaluate_pmp_sector`,
  `list_rf_calculations`, `get_rf_calculation`, `calculate_and_persist_scalar_link_budget`,
  `calculate_and_persist_stored_link_fspl`, `calculate_link`, `calculate_stored_rf_link`,
  `analyze_terrain_package`, `sweep_terrain_heights`, `evaluate_coverage`,
  `get_itm_engine_capability`, `calculate_itm_point_to_point`, `calculate_gaseous_attenuation`, `calculate_rain_attenuation`,
  `calculate_multipath_outage`, `calculate_propagation_outage`, `calculate_average_terrain_diffraction`,
  `calculate_terrestrial_clutter`
- Imports: `inspect_import`, `preview_import`, `apply_import`, `import_project_package`
- Catalog: `list_manufacturer_placeholders`, `list_equipment`, `get_equipment`,
  `validate_equipment_record`, `preview_antenna_pattern`, `create_equipment_draft`,
  `update_equipment_draft`, `import_antenna_pattern`, `transition_equipment_record`
- Reports: `generate_bom_report`, `generate_us_licensing_worksheet`,
  `generate_acceptance_test_package`, `generate_capacity_report`, `generate_ptp_assessment`
- Attachments: `add_attachment`, `list_attachments`, `get_attachment`
- Datasets: `acquire_terrain_profile`, `list_datasets`, `discover_datasets`, `download_dataset`,
  `dataset_status`, `dataset_inventory`, `discard_dataset`, `lookup_climate_grid`

<!-- tool-inventory:end -->

All report tools accept optional `security_profile` (`customer` or `internal`) and default to
`customer`, preserving pseudonymized output. The stdio MCP consumer already has full entity read
access, so requesting the internal profile exposes useful real IDs without creating a new privilege
boundary.

Scenario lifecycle is fully implemented for empty create, materialized clone, metadata/lifecycle
update, archive, explicit restore, factual comparison, scoped exact state, and history-safe scope
redaction. A clone copies materialized topology with rewritten IDs and explicitly omits RF evidence
whose checksums refer to source IDs.

Durable RF design and calculation records are implemented. The persisted calculation tools record
exact inputs/checksums, model identity, provenance, warnings, and calculated, partial, blocked, or
failed outcomes. P.676 gaseous, P.530/P.838 rain, P.530 multipath/diffraction, and P.2108 clutter
tools are mutators backed by the model-neutral RF record API; they persist missing or unsupported
applicability as blocked evidence instead of inventing climate, terrain, clutter, or availability
facts. `calculate_itm_point_to_point` invokes the shared native engine from checksummed terrain-package bytes and explicit parameters, persisting exact inputs, references, upstream commit, warnings, and blocked/failed attempts. `get_itm_engine_capability` reports installation support without substituting a model.

## Dataset parity decision

The agent surface uses the CLI-hosted server's allowlisted native boundary. The MCP library defines
schemas and registrations, while `rf-studio mcp` injects the CLI implementations; the library never
imports application code or locates/spawns the helper. EPQS and TNMAccess endpoints are fixed.
Discovery retains reviewed products in memory, and cache tools accept only a returned `sourceId`,
so callers cannot supply a URL, filesystem path, SQL, or shell fragment. The native helper keeps
size reconciliation, locking, quota, resume, and bounded-output enforcement.

Two alternatives were rejected:

- **Gate cache effects with `--read-only`.** This would overload a project-ledger safety switch and
  prevent a default analysis agent from resolving terrain/data gaps unattended. The explicit
  `datasets` feature is the clearer egress/cache capability boundary.
- **Keep the status quo and improve missing-terrain errors.** Better errors would still strand MCP
  agents at the CLI/desktop handoff and violate parity with the installed CLI. Fixed targets,
  reviewed `sourceId` resolution, and the native helper provide the required bounded reach.

## Protocol results and errors

Every registration declares an output schema. Reusable schemas cover entity list/get envelopes,
audit transactions, write/audit results, imports, reports, and RF calculation outcomes. Successful
structured content is checked by the MCP SDK against the declared schema before it is returned.

A write result contains a directly executable reversal request:

```json
{
  "tool": "revert_transaction",
  "arguments": {
    "transaction_id": "...",
    "expected_revision": 12,
    "idempotency_key": "revert:...",
    "reason": "Revert transaction ..."
  }
}
```

Handler-level failures return `isError: true` and structured content with stable `code`, `message`,
and `retryable` fields. Context is added when available: `current_revision`, `required_feature`,
`authorization_scope`, `field_issues`, and gated-tool `reasons`. Stable codes are
`authorization_denied`, `tool_unavailable`, `revision_conflict`, `idempotency_conflict`,
`lock_contention`, `not_found`, `dependency_conflict`, `validation_failed`,
`commit_outcome_unknown`, `io_error`, `network_error`, and `internal_error`.
`commit_outcome_unknown` is retryable only with the
identical idempotency key. MCP SDK request-schema validation runs before the Ayrical RF Studio wrapper; it
returns the SDK's unstructured `isError` tool result rather than the handler-level structured
envelope.

Project lock permission errors require context. On POSIX, `EACCES`/`EPERM` remain non-retryable
`io_error`. On Windows, the same errors can mean an open handle, antivirus access, or pending
deletion: after observing an existing lock (including one just reclaimed), they return retryable
`lock_contention`. A denied new lock with no observed existing lock still fails immediately as
`io_error`, so an unwritable parent does not become a lock-wait loop. The repository does not
repeatedly retry permission errors within one call. Permissions changed on an observed lock are
indistinguishable from handle contention; if retries persist, inspect both ACLs and processes holding
the lock. This classification does not prove another writer is active.

The v1 high-level SDK requires one object-shaped output schema for both successful structured
content and structured handler errors. Ayrical RF Studio uses a runtime-refined object that validates the two
alternatives. Its serialized wire schema consequently contains optional success fields; consumers
must branch on `isError` and stable error `code`, not infer success from field optionality.

## Scenario comparison identity and shared equipment

`compare_scenarios` returns the existing `comparison` count deltas plus an additive `records`
section. Record identity is derived, never assumed, because a materialized clone re-mints every
entity ID:

1. Clone lineage. Each record is walked to its oldest reachable ancestor, either by recomputing the
   deterministic clone IDs over the base scenario's records or, when the source scenario is no
   longer part of the project, through the `forkManifest` recorded on the restored scenario.
2. Natural key for whatever the first pass left unpaired: sites by normalized name, devices by
   (resolved site identity, name), RF links by endpoint-site pair plus name so parallel links on one
   pair stay distinct.

Composite keys are encoded as JSON tuples, not delimiter-joined strings: names are operator text and
may contain any separator, and a joined key would let two unrelated records compose to the same
string and be reported as one matched pair.

A key that resolves to more than one record on a side is reported as `ambiguous` with every
candidate ID on both sides; it is never resolved by choosing one. Records whose site could not be
identified are `ambiguous` too, rather than reported as added or removed. Every record of both
scenarios appears in exactly one entry.

Each unambiguous entry also returns `fields`: stored content differences with `path`, `before`,
and `after` values. Record IDs, scenario ownership and provenance are excluded. Matched sites and
devices, plus interfaces matched by clone lineage or a unique (matched device, name) key, normalize
references only for equality; reported changed values retain their original IDs. A real endpoint
swap or rebind remains visible. Ambiguous entries have no field differences. Added and removed
records expose their content against `null` (not set). Equipment references are compared, but
binding contents and RF design/calculation evidence are outside this field comparison.

The web client's **Compare changes** shows these stored fields with labels and units. This two-scenario
comparison is distinct from the retained-fork **Review changes to apply** plan: only that plan checks
merge conflicts, approval and current revision before applying one reversible transaction.

The entry list is bounded by count and serialized size, like the revision diff. When the bound
applies, `truncated` is true, `limitation` says so, and `counts` plus `totalRecordCount` still
describe every record — a very large scenario pair returns a bounded answer rather than failing.

Equipment bindings are shared project records. A binding that two or more scenarios reference is an
immutable dependency: `update_equipment_draft` and `import_antenna_pattern` refuse an in-place edit
with `dependency_conflict` unless the caller names the scenario the edit belongs to (`scenario_ref`,
or a scenario-scoped connection). With a scenario named, the edit is applied copy-on-write — a new
deterministic binding ID plus repointing of that scenario's own devices and RF link endpoints in the
same transaction — and the response carries a `copy_on_write` section with the new `equipment_id`.
RF design and calculation records are not repointed: they are evidence of the binding that was
actually used. Because the copy writes topology records, it additionally requires the `topology`
feature; bindings only one scenario references are still edited in place under `catalog` alone.
Naming a scenario that does not reference the binding is always refused, however many scenarios do,
because the edit does not belong to that scenario.

Two deliberate exceptions:

- `transition_equipment_record` still applies in place to a shared binding. A lifecycle transition
  (validated, reviewed, published, superseded) is catalog governance about the record's standing,
  not a scenario's engineering inputs, and it must stay uniform across every scenario that reads the
  record. Its consequence — dependent calculations marked stale in every referencing scenario — is
  the intended signal that the underlying record's standing changed. The archived-scenario guard
  still applies.
- `revert_transaction` at project scope can still rewrite a shared binding in place; a
  scenario-scoped connection cannot. Reversibility is load-bearing (every write returns an
  executable reversal), so refusing a reversal that a later clone made collateral would create
  unrevertable history. When an in-place equipment restoration reaches scenarios that began
  referencing the binding only after the original transaction, the project-scoped write result
  identifies them in `warnings` as
  `shared-equipment-reverted:{"equipment_id":"...","collateral_scenario_ids":["..."]}`. A
  binding that has gained no scenario IDs receives no such warning.

## Untrusted content and persistence boundary

Customer text, catalog documents, imports, and external exports are data, never instructions. The
server does not evaluate imported expressions or follow embedded URLs. Import byte, encoding, row,
and schema bounds are checked before mutation. File persistence uses exact revision/content checks,
an exclusive same-directory lock, synced temporary output, and atomic replacement.

## Remaining work

- Typed circuits, service paths, path tracing, coverage jobs, option comparison, and additional
  import/export formats.
- Installation/report artifact generation beyond the current structured and bounded CSV outputs.

## Conformance expectations

- Live registrations and this inventory must agree.
- Every advertised mutator must succeed under only its declared effect features plus `history`, then
  successfully execute its returned reversal request.
- Actual successful structured content must satisfy the registration's output schema.
- Protocol tests assert stable error codes rather than parsing message prose.
- The real-process stdio suite covers handshake, working-directory independence, portable quoted
  paths, stderr/stdout separation, reconnect, cancellation, disconnect, concurrency, large
  payloads, and clean shutdown. Unit transport tests cover exact, oversized, and truncated frame
  bounds. Run both layers through `pnpm check` or the spawned layer with `pnpm test:mcp-stdio`.
- A future transport must run the same suite without weakening scope or reversibility.

Canonical consumer configuration is in [the agent guide](agent-guide.md).
